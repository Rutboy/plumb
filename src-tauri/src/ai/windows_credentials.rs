//! Credential Manager remains authoritative. DPAPI can back a new entry
//! when Credential Manager explicitly reports Win32 error 8 during creation.
use keyring::{Error, Result};
use sha2::{Digest, Sha256};
use std::{io, ptr, slice};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, LocalFree, ERROR_FILE_NOT_FOUND, ERROR_NOT_ENOUGH_MEMORY, ERROR_SUCCESS,
        HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0,
    },
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
    System::{
        Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW,
            RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_BINARY,
            REG_OPTION_NON_VOLATILE, RRF_NOEXPAND, RRF_RT_ANY, RRF_RT_REG_BINARY,
        },
        Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
    },
};
use zeroize::{Zeroize, Zeroizing};

const REGISTRY: &str = r"Software\Plumb\ProtectedCredentials\v1";
const MAX_SECRET: usize = 2560;
const MAX_BLOB: usize = 8192;

#[derive(Clone, Copy)]
#[repr(u8)]
enum Kind {
    Password = 1,
    Binary = 2,
}

impl Kind {
    fn limit(self) -> usize {
        match self {
            Self::Password => MAX_SECRET / 2 * 3,
            Self::Binary => MAX_SECRET,
        }
    }
}

pub(crate) struct Entry {
    primary: keyring::Entry,
    identity: [u8; 32],
    value: Vec<u16>,
    location: Vec<u16>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn platform(code: u32) -> Error {
    Error::PlatformFailure(Box::new(keyring::windows::Error(code)))
}

fn invalid() -> Error {
    Error::PlatformFailure(Box::new(io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid or conflicting protected credential",
    )))
}

fn status(code: u32) -> Result<()> {
    if code == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(platform(code))
    }
}

fn missing_capacity(error: &Error) -> bool {
    matches!(error, Error::PlatformFailure(cause)
        if cause.downcast_ref::<keyring::windows::Error>()
            .is_some_and(|error| error.0 == ERROR_NOT_ENOUGH_MEMORY))
}

struct Lock(HANDLE);

impl Lock {
    fn acquire(identity: &[u8]) -> Result<Self> {
        let name = wide(&format!(
            r"Global\PlumbProtectedCredentialV1-{}",
            hex(identity)
        ));
        // A kernel mutex covers other Plumb processes using the same scope.
        // An abandoned mutex is safe because each action rereads both stores.
        let handle = unsafe { CreateMutexW(ptr::null(), 0, name.as_ptr()) };
        if handle.is_null() {
            return Err(Error::PlatformFailure(Box::new(io::Error::last_os_error())));
        }
        match unsafe { WaitForSingleObject(handle, 15_000) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
            _ => {
                unsafe { CloseHandle(handle) };
                Err(Error::PlatformFailure(Box::new(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "Credential lock unavailable",
                ))))
            }
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.0);
            CloseHandle(self.0);
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(&mut result, "{byte:02x}").expect("writing to String");
    }
    result
}

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}

impl Entry {
    pub(crate) fn new(service: &str, name: &str) -> Result<Self> {
        Ok(Self::at(
            keyring::Entry::new(service, name)?,
            service,
            name,
            REGISTRY,
        ))
    }

    fn at(primary: keyring::Entry, service: &str, name: &str, registry: &str) -> Self {
        let mut hash = Sha256::new();
        hash.update(b"Plumb Protected Credentials v1\0");
        for component in [service, name] {
            // The Windows target is case insensitive. Vault uses ASCII logical names.
            hash.update((component.len() as u64).to_le_bytes());
            hash.update(component.to_ascii_lowercase());
        }
        let identity: [u8; 32] = hash.finalize().into();
        Self {
            primary,
            identity,
            value: wide(&hex(&identity)),
            location: wide(registry),
        }
    }

    fn primary_present(&self) -> Result<bool> {
        match self.primary.get_secret() {
            Ok(mut bytes) => {
                bytes.zeroize();
                Ok(true)
            }
            Err(Error::NoEntry) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// One bounded REG_BINARY read. A wrong type or truncation fails closed.
    fn protected(&self) -> Result<Option<Vec<u8>>> {
        let mut bytes = vec![0; MAX_BLOB];
        let mut length = MAX_BLOB as u32;
        let code = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                self.location.as_ptr(),
                self.value.as_ptr(),
                RRF_RT_REG_BINARY,
                ptr::null_mut(),
                bytes.as_mut_ptr().cast(),
                &mut length,
            )
        };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        status(code)?;
        if length == 0 || length as usize > MAX_BLOB {
            return Err(invalid());
        }
        bytes.truncate(length as usize);
        Ok(Some(bytes))
    }

    fn publish(&self, encrypted: &[u8]) -> Result<()> {
        let mut handle = ptr::null_mut();
        status(unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                self.location.as_ptr(),
                0,
                ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                ptr::null(),
                &mut handle,
                ptr::null_mut(),
            )
        })?;
        let key = Key(handle);
        status(unsafe {
            RegSetValueExW(
                key.0,
                self.value.as_ptr(),
                0,
                REG_BINARY,
                encrypted.as_ptr(),
                encrypted.len() as u32,
            )
        })
    }

    fn read<T>(
        &self,
        kind: Kind,
        primary: impl FnOnce(&keyring::Entry) -> Result<T>,
        decode: impl FnOnce(Zeroizing<Vec<u8>>) -> Result<T>,
    ) -> Result<T> {
        let _lock = Lock::acquire(&self.identity)?;
        let Some(mut blob) = self.protected()? else {
            return primary(&self.primary);
        };
        if self.primary_present()? {
            return Err(invalid());
        }
        decode(self.crypt(&mut blob, kind, false)?)
    }

    fn write(
        &self,
        mut secret: Zeroizing<Vec<u8>>,
        kind: Kind,
        primary: impl FnOnce(&keyring::Entry) -> Result<()>,
    ) -> Result<()> {
        if secret.len() > kind.limit() {
            return Err(invalid());
        }
        let _lock = Lock::acquire(&self.identity)?;
        let exists = self.primary_present()?;
        if let Some(mut blob) = self.protected()? {
            if exists {
                return Err(invalid());
            }
            self.crypt(&mut blob, kind, false)?;
        } else {
            match primary(&self.primary) {
                Err(error) if !exists && missing_capacity(&error) => {
                    if self.primary_present()? {
                        return Err(error);
                    }
                }
                other => return other,
            }
        }
        let mut encrypted = self.crypt(&mut secret, kind, true)?;
        if self.crypt(&mut encrypted, kind, false)?.as_slice() != secret.as_slice() {
            return Err(invalid());
        }
        self.publish(&encrypted)
    }

    pub(crate) fn get_secret(&self) -> Result<Vec<u8>> {
        self.read(Kind::Binary, keyring::Entry::get_secret, |bytes| {
            Ok(bytes.to_vec())
        })
    }

    pub(crate) fn get_password(&self) -> Result<String> {
        self.read(
            Kind::Password,
            |entry| match entry.get_password() {
                Err(Error::BadEncoding(mut bytes)) => {
                    bytes.zeroize();
                    Err(invalid())
                }
                other => other,
            },
            |mut bytes| {
                String::from_utf8(std::mem::take(&mut *bytes)).map_err(|error| {
                    let mut bytes = error.into_bytes();
                    bytes.zeroize();
                    invalid()
                })
            },
        )
    }

    pub(crate) fn set_secret(&self, secret: &[u8]) -> Result<()> {
        self.write(Zeroizing::new(secret.to_vec()), Kind::Binary, |entry| {
            entry.set_secret(secret)
        })
    }

    pub(crate) fn set_password(&self, password: &str) -> Result<()> {
        // Credential Manager has the same 2560-byte limit in native UTF-16.
        if password.encode_utf16().count() > MAX_SECRET / 2 {
            return Err(invalid());
        }
        self.write(
            Zeroizing::new(password.as_bytes().to_vec()),
            Kind::Password,
            |entry| entry.set_password(password),
        )
    }

    pub(crate) fn delete_credential(&self) -> Result<()> {
        let _lock = Lock::acquire(&self.identity)?;
        // Deletion needs only the existence of this exact value. Even an
        // oversized or malformed entry must be removable without decoding it.
        let mut length = 0;
        let code = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                self.location.as_ptr(),
                self.value.as_ptr(),
                RRF_RT_ANY | RRF_NOEXPAND,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut length,
            )
        };
        if code == ERROR_FILE_NOT_FOUND {
            return self.primary.delete_credential();
        }
        status(code)?;
        if self.primary_present()? {
            return Err(invalid());
        }
        let mut handle = ptr::null_mut();
        status(unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                self.location.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut handle,
            )
        })?;
        let key = Key(handle);
        status(unsafe { RegDeleteValueW(key.0, self.value.as_ptr()) })
    }

    fn crypt(&self, bytes: &mut [u8], kind: Kind, protect: bool) -> Result<Zeroizing<Vec<u8>>> {
        let mut entropy = [0; 33];
        entropy[..32].copy_from_slice(&self.identity);
        entropy[32] = kind as u8;
        let input = blob(bytes);
        let entropy = blob(&mut entropy);
        let mut output = DpapiOutput(CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: ptr::null_mut(),
        });
        let ok = unsafe {
            if protect {
                CryptProtectData(
                    &input,
                    ptr::null(),
                    &entropy,
                    ptr::null(),
                    ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    ptr::null_mut(),
                    &entropy,
                    ptr::null(),
                    ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            }
        };
        if ok == 0 {
            return Err(Error::PlatformFailure(Box::new(io::Error::last_os_error())));
        }
        let length = output.0.cbData as usize;
        if length > if protect { MAX_BLOB } else { kind.limit() } {
            return Err(invalid());
        }
        if length == 0 {
            return Ok(Zeroizing::new(Vec::new()));
        }
        if output.0.pbData.is_null() {
            return Err(invalid());
        }
        // DPAPI owns the allocation until DpapiOutput wipes and frees it.
        let data = unsafe { slice::from_raw_parts(output.0.pbData, length) };
        Ok(Zeroizing::new(data.to_vec()))
    }
}

fn blob(bytes: &mut [u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_mut_ptr(),
    }
}

struct DpapiOutput(CRYPT_INTEGER_BLOB);

impl Drop for DpapiOutput {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            unsafe {
                slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize).zeroize();
                LocalFree(self.0.pbData.cast());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::RegDeleteTreeW;

    struct Fixture(String);

    impl Fixture {
        fn new() -> Self {
            Self(format!(
                r"Software\Plumb\ProtectedCredentials\test-{}",
                uuid::Uuid::new_v4()
            ))
        }

        fn entry(&self, name: &str) -> Entry {
            let primary = keyring::Entry::new_with_credential(Box::new(
                keyring::mock::MockCredential::default(),
            ));
            Entry::at(primary, &self.0, name, &self.0)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only a randomized test subtree can be removed here.
            unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&self.0).as_ptr()) };
        }
    }

    fn simulated_write(entry: &Entry, kind: Kind, bytes: &[u8], code: u32) -> Result<()> {
        entry.write(Zeroizing::new(bytes.to_vec()), kind, |_| {
            Err(platform(code))
        })
    }

    #[test]
    fn dpapi_round_trip_binds_identity_and_type_and_supports_removal() {
        let fixture = Fixture::new();
        let entry = fixture.entry("password");
        let password = "Synthetic пароль";
        simulated_write(
            &entry,
            Kind::Password,
            password.as_bytes(),
            ERROR_NOT_ENOUGH_MEMORY,
        )
        .unwrap();
        let reopened = fixture.entry("password");
        let blob = reopened.protected().unwrap().unwrap();
        assert!(!blob
            .windows(password.len())
            .any(|part| part == password.as_bytes()));
        assert_eq!(reopened.get_password().unwrap(), password);
        assert!(reopened.get_secret().is_err());
        let other = fixture.entry("different-entry");
        other.publish(&blob).unwrap();
        assert!(other.get_password().is_err());
        reopened.set_password("Replaced password").unwrap();
        assert_eq!(reopened.get_password().unwrap(), "Replaced password");
        assert!(matches!(reopened.primary.get_secret(), Err(Error::NoEntry)));
        reopened.delete_credential().unwrap();
        assert!(matches!(reopened.get_password(), Err(Error::NoEntry)));
        let binary = fixture.entry("binary");
        simulated_write(
            &binary,
            Kind::Binary,
            &[0, 255, 0, 1],
            ERROR_NOT_ENOUGH_MEMORY,
        )
        .unwrap();
        assert_eq!(
            fixture.entry("binary").get_secret().unwrap(),
            [0, 255, 0, 1]
        );
        assert!(binary.get_password().is_err());
    }

    #[test]
    fn fallback_requires_new_entry_and_specific_write_error() {
        let fixture = Fixture::new();
        let entry = fixture.entry("new");
        assert!(simulated_write(&entry, Kind::Binary, b"new", 5).is_err());
        assert!(entry.protected().unwrap().is_none());
        entry.primary.set_secret(b"original").unwrap();
        assert!(simulated_write(&entry, Kind::Binary, b"new", ERROR_NOT_ENOUGH_MEMORY).is_err());
        assert!(entry.protected().unwrap().is_none());
        assert_eq!(entry.get_secret().unwrap(), b"original");

        let racing = fixture.entry("race");
        let result = racing.write(Zeroizing::new(b"new".to_vec()), Kind::Binary, |primary| {
            primary.set_secret(b"intervening").unwrap();
            Err(platform(ERROR_NOT_ENOUGH_MEMORY))
        });
        assert!(result.is_err());
        assert!(racing.protected().unwrap().is_none());
        assert_eq!(racing.get_secret().unwrap(), b"intervening");
    }

    #[test]
    fn explicit_removal_does_not_require_a_readable_blob() {
        let fixture = Fixture::new();
        let entry = fixture.entry("damaged");
        for size in [0, MAX_BLOB + 1] {
            entry.publish(&vec![0; size]).unwrap();
            assert!(entry.get_secret().is_err());
            assert!(entry.set_secret(b"replacement").is_err());
            entry.primary.set_secret(b"keep").unwrap();
            assert!(entry.delete_credential().is_err());
            assert_eq!(entry.primary.get_secret().unwrap(), b"keep");
            entry.primary.delete_credential().unwrap();
            entry.delete_credential().unwrap();
            assert!(matches!(entry.get_secret(), Err(Error::NoEntry)));
        }
    }

    #[test]
    fn corrupt_and_conflicting_records_fail_closed() {
        let fixture = Fixture::new();
        let entry = fixture.entry("corrupt");
        simulated_write(&entry, Kind::Binary, b"synthetic", ERROR_NOT_ENOUGH_MEMORY).unwrap();
        let mut blob = entry.protected().unwrap().unwrap();
        blob.truncate(blob.len() / 2);
        entry.publish(&blob).unwrap();
        assert!(entry.get_secret().is_err());
        assert!(entry.set_secret(b"replacement").is_err());
        assert_eq!(entry.protected().unwrap().unwrap(), blob);
        entry.primary.set_secret(b"system").unwrap();
        assert!(entry.get_secret().is_err());
        assert!(entry.delete_credential().is_err());
        assert_eq!(entry.primary.get_secret().unwrap(), b"system");
        assert_eq!(entry.protected().unwrap().unwrap(), blob);
        entry.primary.delete_credential().unwrap();
        entry.delete_credential().unwrap();
        assert!(matches!(entry.get_secret(), Err(Error::NoEntry)));
    }
}
