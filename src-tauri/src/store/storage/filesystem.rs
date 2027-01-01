use crate::model::{Error, Result};
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::time::SystemTime;

pub(super) use platform::{available, MediaDirectory};

fn check_version(file: &File, size: u64, modified: SystemTime) -> Result<()> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() != size || metadata.modified()? != modified {
        return Err(Error::Conflict);
    }
    Ok(())
}

fn file_error(error: std::io::Error) -> Error {
    if error.kind() == std::io::ErrorKind::NotFound {
        Error::Missing
    } else {
        Error::File
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::fs::OpenOptions;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::GENERIC_READ;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, GetDiskFreeSpaceExW, GetFileInformationByHandle,
        GetFinalPathNameByHandleW, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED,
        FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, VOLUME_NAME_DOS,
    };

    pub(in super::super) struct MediaDirectory {
        _root: File,
        dir: File,
        path: std::path::PathBuf,
    }

    fn info(file: &File) -> Result<BY_HANDLE_FILE_INFORMATION> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The owned file keeps the handle valid across the call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(Error::File);
        }
        Ok(info)
    }

    fn directory(path: &Path) -> Result<File> {
        let file = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let attributes = info(&file)?.dwFileAttributes;
        if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || attributes & FILE_ATTRIBUTE_DIRECTORY == 0
        {
            return Err(Error::File);
        }
        Ok(file)
    }

    fn identity(file: &File) -> Result<(u64, u64)> {
        let info = info(file)?;
        Ok((
            u64::from(info.dwVolumeSerialNumber),
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        ))
    }

    fn resolved(file: &File) -> Result<std::path::PathBuf> {
        let mut path = vec![0u16; 260];
        loop {
            // The held handle is valid and Windows writes at most the buffer length.
            let length = unsafe {
                GetFinalPathNameByHandleW(
                    file.as_raw_handle(),
                    path.as_mut_ptr(),
                    path.len() as u32,
                    FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
                )
            } as usize;
            if length == 0 || length > 32_767 {
                return Err(Error::File);
            }
            if length < path.len() {
                return Ok(std::ffi::OsString::from_wide(&path[..length]).into());
            }
            path.resize(length + 1, 0);
        }
    }

    impl MediaDirectory {
        pub(in super::super) fn open(root: &Path) -> Result<Self> {
            Self::subdir(root, "media", false)
        }

        pub(in super::super) fn subdir(root: &Path, name: &str, create: bool) -> Result<Self> {
            // Keep both directory handles open without FILE_SHARE_DELETE so
            // neither directory can be swapped with a reparse point.
            let root_handle = directory(root)?;
            let root_path = resolved(&root_handle)?;
            let path = root_path.join(name);
            if create && !path.try_exists()? {
                fs::create_dir(&path)?;
            }
            let dir = directory(&path)?;
            let path = resolved(&dir)?;
            if path.parent() != Some(&root_path) {
                return Err(Error::File);
            }
            Ok(Self {
                _root: root_handle,
                dir,
                path,
            })
        }

        pub(in super::super) fn write_marker(&self, name: &str, bytes: &[u8]) -> Result<()> {
            let stage = format!(".stage-{}.partial", uuid::Uuid::new_v4());
            let mut staged = tempfile::Builder::new()
                .prefix(&stage)
                .rand_bytes(0)
                .tempfile_in(&self.path)?;
            staged.write_all(bytes)?;
            staged.as_file().sync_all()?;
            staged
                .persist_noclobber(self.path.join(name))
                .map_err(|_| Error::File)?;
            Ok(())
        }

        pub(in super::super) fn identity(&self) -> Result<(u64, u64)> {
            identity(&self.dir)
        }

        pub(in super::super) fn open_file(&self, name: &str) -> Result<File> {
            let file = OpenOptions::new()
                .access_mode(GENERIC_READ | DELETE)
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.path.join(name))
                .map_err(file_error)?;
            let entry = info(&file)?;
            if entry.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)
                != 0
                || entry.nNumberOfLinks != 1
                || resolved(&file)?.parent() != Some(&self.path)
            {
                return Err(Error::File);
            }
            Ok(file)
        }

        pub(in super::super) fn sync(&self) -> Result<()> {
            Ok(())
        }

        pub(in super::super) fn recover_held(&self, _name: &str, _journal: &Self) -> Result<()> {
            Ok(())
        }

        pub(in super::super) fn remove_media(
            &self,
            name: &str,
            file: File,
            size: u64,
            modified: SystemTime,
            _journal: &Self,
        ) -> Result<()> {
            self.remove(name, file, size, modified)
        }

        pub(in super::super) fn remove(
            &self,
            _name: &str,
            file: File,
            size: u64,
            modified: SystemTime,
        ) -> Result<()> {
            check_version(&file, size, modified)?;
            if info(&file)?.nNumberOfLinks != 1 {
                return Err(Error::Conflict);
            }
            let delete = FILE_DISPOSITION_INFO { DeleteFile: true };
            // Delete the file identified by this handle, without resolving
            // its pathname again. The handle was opened without write/delete sharing.
            let ok = unsafe {
                SetFileInformationByHandle(
                    file.as_raw_handle(),
                    FileDispositionInfo,
                    std::ptr::from_ref(&delete).cast(),
                    std::mem::size_of_val(&delete) as u32,
                )
            };
            drop(file);
            if ok == 0 {
                Err(Error::File)
            } else {
                Ok(())
            }
        }
    }

    pub(in super::super) fn available(root: &Path) -> Option<u64> {
        let root = directory(root).ok()?;
        let path = resolved(&root).ok()?;
        let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut available = 0;
        // The path is NUL terminated and the output lives through the call.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                path.as_ptr(),
                &mut available,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(available)
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::ffi::CString;
    use std::fs::OpenOptions;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    const NO_FOLLOW: libc::c_int = libc::O_NOFOLLOW | libc::O_CLOEXEC;
    pub(in super::super) struct MediaDirectory(File);

    fn directory(path: &Path) -> Result<File> {
        Ok(OpenOptions::new()
            .read(true)
            .custom_flags(NO_FOLLOW | libc::O_DIRECTORY)
            .open(path)?)
    }

    fn open_at(dir: &File, name: &CString, flags: libc::c_int) -> Result<File> {
        // The path has one component and is resolved relative to an open directory.
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | NO_FOLLOW | flags,
            )
        };
        if fd < 0 {
            return Err(file_error(std::io::Error::last_os_error()));
        }
        // Ownership transfers from openat to the File.
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    fn move_exclusive(from: &File, old: &CString, to: &File, new: &CString) -> Result<()> {
        // The names are validated single components and both directories are open.
        #[cfg(target_os = "macos")]
        let result = unsafe {
            libc::renameatx_np(
                from.as_raw_fd(),
                old.as_ptr(),
                to.as_raw_fd(),
                new.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                from.as_raw_fd(),
                old.as_ptr(),
                to.as_raw_fd(),
                new.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let result = -1;
        if result == 0 {
            Ok(())
        } else {
            Err(file_error(std::io::Error::last_os_error()))
        }
    }

    fn same_file(a: &File, b: &File) -> Result<bool> {
        let a = a.metadata()?;
        let b = b.metadata()?;
        Ok(a.dev() == b.dev() && a.ino() == b.ino() && a.nlink() == 1 && b.nlink() == 1)
    }

    impl MediaDirectory {
        pub(in super::super) fn open(root: &Path) -> Result<Self> {
            Self::subdir(root, "media", false)
        }

        pub(in super::super) fn subdir(root: &Path, name: &str, create: bool) -> Result<Self> {
            let directory = directory(root)?;
            let name = CString::new(name).map_err(|_| Error::File)?;
            if create {
                // mkdirat resolves a constant single component under the held root.
                let result = unsafe { libc::mkdirat(directory.as_raw_fd(), name.as_ptr(), 0o700) };
                if result == 0 {
                    directory.sync_all()?;
                } else if std::io::Error::last_os_error().kind()
                    != std::io::ErrorKind::AlreadyExists
                {
                    return Err(Error::File);
                }
            }
            let subdir = open_at(&directory, &name, libc::O_DIRECTORY)?;
            if name.as_bytes() != b"media" && subdir.metadata()?.mode() & 0o077 != 0 {
                return Err(Error::File);
            }
            Ok(Self(subdir))
        }

        pub(in super::super) fn write_marker(&self, name: &str, bytes: &[u8]) -> Result<()> {
            let stage = CString::new(format!(".stage-{}.partial", uuid::Uuid::new_v4()))
                .map_err(|_| Error::File)?;
            let name = CString::new(name).map_err(|_| Error::File)?;
            let parent = self.0.as_raw_fd();
            // Both names are native-generated single components. Creation
            // is exclusive and no rename can redirect operations outside the fd.
            let fd = unsafe {
                libc::openat(
                    parent,
                    stage.as_ptr(),
                    libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | NO_FOLLOW,
                    0o600 as libc::c_uint,
                )
            };
            if fd < 0 {
                return Err(Error::File);
            }
            let mut file = unsafe { File::from_raw_fd(fd) };
            let result = (|| {
                file.write_all(bytes)?;
                file.sync_all()?;
                move_exclusive(&self.0, &stage, &self.0, &name)
            })();
            if result.is_err() {
                // Discard an uncommitted staging entry on the same held fd.
                let _ = unsafe { libc::unlinkat(parent, stage.as_ptr(), 0) };
            }
            result?;
            self.0.sync_all()?;
            Ok(())
        }

        pub(in super::super) fn identity(&self) -> Result<(u64, u64)> {
            let metadata = self.0.metadata()?;
            Ok((metadata.dev(), metadata.ino()))
        }

        pub(in super::super) fn open_file(&self, name: &str) -> Result<File> {
            let name = CString::new(name).map_err(|_| Error::Invalid)?;
            let file = open_at(&self.0, &name, libc::O_NONBLOCK)?;
            let metadata = file.metadata()?;
            if !metadata.is_file() || metadata.nlink() != 1 {
                return Err(Error::File);
            }
            Ok(file)
        }

        pub(in super::super) fn sync(&self) -> Result<()> {
            Ok(self.0.sync_all()?)
        }

        pub(in super::super) fn recover_held(&self, name: &str, journal: &Self) -> Result<()> {
            let held_name = format!(".held-{name}");
            let held = CString::new(held_name).map_err(|_| Error::File)?;
            let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
            // Detect an occupied slot without opening or dereferencing it.
            if unsafe {
                libc::fstatat(
                    journal.0.as_raw_fd(),
                    held.as_ptr(),
                    metadata.as_mut_ptr(),
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            } != 0
            {
                return match file_error(std::io::Error::last_os_error()) {
                    Error::Missing => Ok(()),
                    err => Err(err),
                };
            }
            let original = CString::new(name).map_err(|_| Error::File)?;
            move_exclusive(&journal.0, &held, &self.0, &original)?;
            journal.sync()?;
            self.sync()
        }

        pub(in super::super) fn remove_media(
            &self,
            name: &str,
            file: File,
            size: u64,
            modified: SystemTime,
            journal: &Self,
        ) -> Result<()> {
            check_version(&file, size, modified)?;
            let held_name = format!(".held-{name}");
            let original = CString::new(name).map_err(|_| Error::File)?;
            let held = CString::new(held_name.as_str()).map_err(|_| Error::File)?;
            // Atomically isolate the directory entry, then check whether the
            // moved entry is the expected inode before unlinking it.
            move_exclusive(&self.0, &original, &journal.0, &held)?;
            let result = (|| {
                let staged = journal.open_file(&held_name)?;
                if !same_file(&file, &staged)? {
                    return Err(Error::Conflict);
                }
                journal.sync()?;
                self.sync()?;
                #[cfg(test)]
                crate::tests::checkpoint("storage-reclaim-quarantined");
                journal.remove(&held_name, staged, size, modified)
            })();
            if result.is_err() {
                // If another entry now occupies the original name, leave
                // the held file intact for recovery instead of replacing it.
                let _ = move_exclusive(&journal.0, &held, &self.0, &original);
            }
            result
        }

        pub(in super::super) fn remove(
            &self,
            name: &str,
            file: File,
            size: u64,
            modified: SystemTime,
        ) -> Result<()> {
            check_version(&file, size, modified)?;
            let current = self.open_file(name)?;
            if !same_file(&file, &current)? {
                return Err(Error::Conflict);
            }
            check_version(&current, size, modified)?;
            let name = CString::new(name).map_err(|_| Error::Invalid)?;
            // unlinkat never follows a symlink and cannot leave the pinned
            // parent. The managed filename has already been validated.
            if unsafe { libc::unlinkat(self.0.as_raw_fd(), name.as_ptr(), 0) } != 0 {
                return Err(Error::File);
            }
            Ok(())
        }
    }

    pub(in super::super) fn available(root: &Path) -> Option<u64> {
        let dir = directory(root).ok()?;
        let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        // fstatvfs initializes the output on success.
        if unsafe { libc::fstatvfs(dir.as_raw_fd(), stats.as_mut_ptr()) } != 0 {
            return None;
        }
        let stats = unsafe { stats.assume_init() };
        let bytes = u128::from(stats.f_bavail) * u128::from(stats.f_frsize);
        u64::try_from(bytes).ok()
    }
}
