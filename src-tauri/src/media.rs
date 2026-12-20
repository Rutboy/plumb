use crate::{
    model::{Attachment, Error, Result, WikiBinding},
    store::{serialize_wiki_bindings, valid_id, Store, MIGRATIONS},
};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const TABLES: &[&str] = &[
    "settings",
    "workspaces",
    "folders",
    "notes",
    "note_versions",
    "references_index",
    "boards",
    "tasks",
    "calendars",
    "events",
    "attachments",
    "folder_preferences",
    "kanban_columns",
    "card_positions",
    "meeting_series",
    "meeting_slots",
    "meeting_notes",
    "calendar_links",
    "moved_wiki_links",
];

fn backup_has_table(version: i64, table: &str) -> bool {
    match table {
        "calendar_links" | "moved_wiki_links" => version >= 10,
        "folder_preferences" | "kanban_columns" | "card_positions" => version >= 5,
        "meeting_series" | "meeting_slots" | "meeting_notes" => version >= 8,
        _ => true,
    }
}

fn regular_file(path: &Path) -> Result<File> {
    if !path.symlink_metadata()?.file_type().is_file() {
        return Err(Error::Invalid);
    }
    Ok(File::open(path)?)
}

fn classification(name: &str, header: &[u8]) -> (&'static str, &'static str) {
    let riff = |tag: &[u8]| header.starts_with(b"RIFF") && header.get(8..12) == Some(tag);
    if header.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ("image", "png");
    }
    if header.starts_with(&[0xff, 0xd8, 0xff]) {
        return ("image", "jpg");
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return ("image", "gif");
    }
    if riff(b"WEBP") {
        return ("image", "webp");
    }
    if header.starts_with(b"BM") {
        return ("image", "bmp");
    }
    if header.get(4..12) == Some(b"ftypavif") {
        return ("image", "avif");
    }
    if riff(b"WAVE") {
        return ("audio", "wav");
    }
    if header.starts_with(b"fLaC") {
        return ("audio", "flac");
    }
    let extension = Path::new(name)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    match extension.as_str() {
        "mp3" if header.starts_with(b"ID3") || header.first() == Some(&0xff) => ("audio", "mp3"),
        "aac" if header.first() == Some(&0xff) => ("audio", "aac"),
        "m4a" | "mp4" if header.get(4..8) == Some(b"ftyp") => ("audio", "m4a"),
        "ogg" | "oga" | "opus" if header.starts_with(b"OggS") => ("audio", "ogg"),
        "webm" if header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) => ("audio", "webm"),
        _ => ("file", "bin"),
    }
}

fn safe_name(value: &str) -> String {
    let clean: String = value
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                ch
            }
        })
        .take(220)
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    if clean.is_empty() {
        "attachment".to_owned()
    } else {
        clean.to_owned()
    }
}

fn write_new(path: &Path, mut source: impl Read) -> io::Result<u64> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    let result = io::copy(&mut source, &mut file).and_then(|size| {
        file.flush()?;
        file.sync_all()?;
        Ok(size)
    });
    if result.is_err() {
        drop(file);
        let _ = fs::remove_file(path);
    }
    result
}

fn same_contents(left: File, right: File) -> Result<bool> {
    if left.metadata()?.len() != right.metadata()?.len() {
        return Ok(false);
    }
    let mut left = BufReader::new(left);
    let mut right = BufReader::new(right);
    let length = left.get_ref().metadata()?.len();
    let mut first = [0; 65536];
    let mut second = [0; 65536];
    let mut remaining = length;
    while remaining > 0 {
        let count = remaining.min(first.len() as u64) as usize;
        left.read_exact(&mut first[..count])?;
        right.read_exact(&mut second[..count])?;
        if first[..count] != second[..count] {
            return Ok(false);
        }
        remaining -= count as u64;
    }
    Ok(true)
}

fn safe_filename(id: &str, filename: &str) -> Result<()> {
    valid_id(id)?;
    if let Some((stem, ext)) = filename.split_once('.') {
        if stem == id
            && matches!(
                ext,
                "bin"
                    | "png"
                    | "jpg"
                    | "gif"
                    | "webp"
                    | "bmp"
                    | "avif"
                    | "wav"
                    | "flac"
                    | "mp3"
                    | "m4a"
                    | "aac"
                    | "ogg"
                    | "webm"
            )
        {
            return Ok(());
        }
    }
    Err(Error::Invalid)
}

#[cfg(unix)]
fn sync_dir(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn sync_dir(_: &Path) -> Result<()> {
    Ok(())
}

impl Store {
    pub fn attachment(&self, id: &str) -> Result<Attachment> {
        valid_id(id)?;
        let item = self.db.query_row(
            "SELECT id,name,filename,kind,size FROM attachments WHERE id=?1",
            [id],
            |r| {
                Ok(Attachment {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    filename: r.get(2)?,
                    kind: r.get(3)?,
                    size: r.get::<_, i64>(4)? as u64,
                })
            },
        )?;
        safe_filename(id, &item.filename)?;
        Ok(item)
    }

    pub fn import_file(&self, path: &Path) -> Result<Attachment> {
        self.import_path(path, false)
    }

    pub fn import_audio_file(&self, path: &Path) -> Result<Attachment> {
        self.import_path(path, true)
    }

    fn import_path(&self, path: &Path, audio_only: bool) -> Result<Attachment> {
        self.import(
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .as_ref(),
            regular_file(path)?,
            audio_only,
        )
    }

    pub fn import_bytes(&self, name: &str, bytes: &[u8]) -> Result<Attachment> {
        self.import(name, bytes, false)
    }

    fn import(&self, name: &str, mut input: impl Read, audio_only: bool) -> Result<Attachment> {
        let mut header = Vec::with_capacity(32);
        input.by_ref().take(32).read_to_end(&mut header)?;
        if header.is_empty() {
            return Err(Error::Invalid);
        }
        let name = safe_name(name);
        let (kind, ext) = classification(&name, &header);
        if audio_only && kind != "audio" {
            return Err(Error::Invalid);
        }
        let id = Uuid::new_v4().to_string();
        let filename = format!("{id}.{ext}");
        let directory = self.root.join("media");
        let staged = directory.join(format!(".{id}.partial"));
        let target = directory.join(&filename);
        let size = write_new(&staged, header.as_slice().chain(input))?;
        if let Err(error) = fs::rename(&staged, &target) {
            let _ = fs::remove_file(&staged);
            return Err(error.into());
        }
        let result = sync_dir(&directory).and_then(|()| {
            self.db.execute(
                "INSERT INTO attachments VALUES (?1,?2,?3,?4,?5)",
                params![
                    id,
                    name,
                    filename,
                    kind,
                    i64::try_from(size).map_err(|_| Error::TooLarge)?
                ],
            )?;
            Ok(())
        });
        if result.is_err() {
            let _ = fs::remove_file(&target);
        }
        result?;
        Ok(Attachment {
            id,
            name,
            filename,
            kind: kind.to_owned(),
            size,
        })
    }

    pub fn export_file(&self, id: &str, target: &Path) -> Result<()> {
        let source = self.root.join("media").join(self.attachment(id)?.filename);
        self.write_export(target, regular_file(&source)?)
    }

    pub fn write_export(&self, target: &Path, contents: impl Read) -> Result<()> {
        let parent = target.parent().ok_or(Error::Invalid)?.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?) {
            return Err(Error::Invalid);
        }
        let staged = parent.join(format!(".plumb-{}.partial", Uuid::new_v4()));
        write_new(&staged, contents)?;
        if let Err(error) = fs::rename(&staged, target) {
            let _ = fs::remove_file(&staged);
            return Err(error.into());
        }
        Ok(())
    }

    pub fn write_note_download(
        &self,
        folder: &Path,
        filename: &str,
        bytes: &[u8],
    ) -> Result<PathBuf> {
        let parent = folder.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?)
            || Path::new(filename)
                .file_name()
                .and_then(|name| name.to_str())
                != Some(filename)
        {
            return Err(Error::Invalid);
        }
        let stem = filename.strip_suffix(".md").ok_or(Error::Invalid)?;
        for sequence in 0..=u32::MAX {
            let target = if sequence == 0 {
                parent.join(filename)
            } else {
                parent.join(format!("{stem} ({sequence}).md"))
            };
            match write_new(&target, bytes) {
                Ok(_) => return Ok(target),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            }
        }
        Err(Error::File)
    }

    pub fn backup(&self, parent: &Path) -> Result<PathBuf> {
        let parent = parent.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?) {
            return Err(Error::Invalid);
        }
        let id = Uuid::new_v4();
        let name = format!("Plumb-{id}");
        let stage = parent.join(format!(".{name}.partial"));
        fs::create_dir(&stage)?;
        let result = (|| {
            let media = stage.join("media");
            fs::create_dir(&media)?;
            let database = stage.join("plumb.sqlite3");
            self.db
                .backup("main", &database, None::<fn(rusqlite::backup::Progress)>)?;
            Connection::open(&database)?.execute_batch("PRAGMA journal_mode=DELETE;")?;
            OpenOptions::new().write(true).open(database)?.sync_all()?;
            copy_media(&self.db, "main", &self.root.join("media"), &media)?;
            sync_dir(&media)?;
            sync_dir(&stage)?;
            let target = parent.join(name);
            fs::rename(&stage, &target)?;
            sync_dir(&parent)?;
            Ok(target)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&stage);
        }
        result
    }

    pub fn restore(&mut self, source: &Path) -> Result<()> {
        let source = source.canonicalize()?;
        let path = source.join("plumb.sqlite3");
        if source.starts_with(self.root.canonicalize()?)
            || !path.symlink_metadata()?.file_type().is_file()
            || !source
                .join("media")
                .symlink_metadata()?
                .file_type()
                .is_dir()
        {
            return Err(Error::Backup);
        }
        let backup = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        backup.execute_batch("PRAGMA trusted_schema=OFF;")?;
        let version: i64 = backup.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let check: String = backup.pragma_query_value(None, "quick_check", |r| r.get(0))?;
        if !(2..=MIGRATIONS.len() as i64).contains(&version) || check != "ok" {
            return Err(Error::Backup);
        }
        for table in TABLES {
            if !backup_has_table(version, table) {
                continue;
            }
            let found: bool = backup.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=?1 AND type='table')",
                [table],
                |r| r.get(0),
            )?;
            if !found {
                return Err(Error::Backup);
            }
        }
        let media = self.root.join("media");
        copy_media(&backup, "main", &source.join("media"), &media)?;
        sync_dir(&media)?;
        drop(backup);
        self.db.execute(
            "ATTACH DATABASE ?1 AS restored",
            [path.to_string_lossy().as_ref()],
        )?;
        let result = (|| {
            let tx = self
                .db
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch("PRAGMA defer_foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
            // The local FTS triggers need SQLite's standard virtual-table access.
            // Stage only plain tables from the source with trusted_schema disabled.
            for table in TABLES {
                if !backup_has_table(version, table) {
                    continue;
                }
                tx.execute_batch(&format!(
                    "CREATE TEMP TABLE restore_{table} AS SELECT * FROM restored.{table};"
                ))?;
                if version < 9 && *table == "folder_preferences" {
                    tx.execute_batch("ALTER TABLE temp.restore_folder_preferences ADD COLUMN meeting_notes INTEGER NOT NULL DEFAULT 0;")?;
                }
                if version < 6 && *table == "calendars" {
                    tx.execute_batch("ALTER TABLE temp.restore_calendars ADD COLUMN color TEXT NOT NULL DEFAULT 'blue';ALTER TABLE temp.restore_calendars ADD COLUMN description TEXT NOT NULL DEFAULT '';")?;
                }
                if version < 6 && *table == "events" {
                    tx.execute_batch("ALTER TABLE temp.restore_events ADD COLUMN details TEXT NOT NULL DEFAULT '{}';")?;
                }
                if version < 8 && *table == "events" {
                    tx.execute_batch("ALTER TABLE temp.restore_events ADD COLUMN time_zone TEXT;")?;
                }
                if version < 5 && *table == "folders" {
                    tx.execute_batch("ALTER TABLE temp.restore_folders ADD COLUMN area TEXT NOT NULL DEFAULT 'notes';")?;
                }
                if version < 4 && matches!(*table, "notes" | "note_versions") {
                    tx.execute_batch(&format!(
                        "ALTER TABLE temp.restore_{table} ADD COLUMN wiki_bindings TEXT NOT NULL DEFAULT '[]';"
                    ))?;
                }
                if version < 7 && *table == "notes" {
                    tx.execute_batch("ALTER TABLE temp.restore_notes ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]';ALTER TABLE temp.restore_notes ADD COLUMN task_epoch INTEGER NOT NULL DEFAULT 0;")?;
                }
            }
            tx.execute_batch("PRAGMA trusted_schema=ON;")?;
            for table in TABLES.iter().rev() {
                tx.execute_batch(&format!("DELETE FROM main.{table};"))?;
            }
            for table in TABLES {
                if !backup_has_table(version, table) {
                    continue;
                }
                if version == 2 && *table == "tasks" {
                    tx.execute_batch(
                        "INSERT INTO main.tasks(id,workspace_id,board_id,title,status,due_day,recurrence,repeat_anchor,next_generated)
                         SELECT id,workspace_id,board_id,title,status,due_day,recurrence,
                             CASE WHEN recurrence IS NOT NULL THEN due_day END,
                             (recurrence IS NOT NULL AND status='done') FROM temp.restore_tasks;
                         DROP TABLE temp.restore_tasks;",
                    )?;
                } else {
                    tx.execute_batch(&format!("INSERT INTO main.{table} SELECT * FROM temp.restore_{table}; DROP TABLE temp.restore_{table};"))?;
                }
            }
            if version < 8 {
                tx.execute_batch("INSERT INTO meeting_notes SELECT id,note_id FROM events WHERE note_id IS NOT NULL;UPDATE events SET note_id=NULL;")?;
            }
            crate::store::validate_task_metadata(&tx)?;
            crate::store::meetings::validate_links(&tx)?;
            crate::store::tree::validate_restored_tree(&tx)?;
            crate::store::tree::validate_aliases(&tx)?;
            if version >= 4 {
                validate_restored_wiki_bindings(&tx)?;
            }
            tx.commit()?;
            Ok(())
        })();
        self.db
            .execute_batch("PRAGMA trusted_schema=ON; DETACH DATABASE restored;")?;
        result
    }
}

pub(crate) fn validate_restored_wiki_bindings(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let mut statement = tx.prepare(
        "SELECT workspace_id, markdown, wiki_bindings,id FROM notes WHERE wiki_bindings <> '[]'
         UNION ALL
         SELECT n.workspace_id, v.markdown, v.wiki_bindings,n.id
           FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE v.wiki_bindings <> '[]'",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let workspace: String = row.get(0)?;
        let markdown: String = row.get(1)?;
        let value: String = row.get(2)?;
        let bindings: Vec<WikiBinding> = serde_json::from_str(&value).map_err(|_| Error::Backup)?;
        let encoded = serialize_wiki_bindings(
            tx,
            &workspace,
            &row.get::<_, String>(3)?,
            &markdown,
            bindings,
        )
        .map_err(|_| Error::Backup)?;
        // Restore must not silently accept the stale-editor conversion. The
        // archived JSON itself has to contain canonical, scoped bindings.
        let parse =
            |text: &str| serde_json::from_str::<serde_json::Value>(text).map_err(|_| Error::Backup);
        if parse(&encoded)? != parse(&value)? {
            return Err(Error::Backup);
        }
    }
    Ok(())
}

fn copy_media(db: &Connection, schema: &str, source: &Path, target: &Path) -> Result<()> {
    let mut rows = db.prepare(&format!(
        "SELECT id,filename,size FROM {schema}.attachments"
    ))?;
    let entries = rows.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;
    for entry in entries {
        let (id, filename, size) = entry?;
        let size = u64::try_from(size).map_err(|_| Error::Backup)?;
        safe_filename(&id, &filename)?;
        let path = source.join(&filename);
        let file = regular_file(&path)?;
        if file.metadata()?.len() != size {
            return Err(Error::Backup);
        }
        let destination = target.join(filename);
        if destination.exists() {
            if !same_contents(file, regular_file(&destination)?)? {
                return Err(Error::Conflict);
            }
        } else {
            let staged = target.join(format!(".{id}.{}.partial", Uuid::new_v4()));
            let written = write_new(&staged, file)?;
            if written != size {
                let _ = fs::remove_file(&staged);
                return Err(Error::Backup);
            }
            if let Err(error) = fs::rename(&staged, destination) {
                let _ = fs::remove_file(&staged);
                return Err(error.into());
            }
        }
    }
    Ok(())
}

pub fn read_ics(path: &Path) -> Result<String> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    let mut bytes = Vec::new();
    regular_file(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::TooLarge);
    }
    String::from_utf8(bytes).map_err(|_| Error::Invalid)
}
