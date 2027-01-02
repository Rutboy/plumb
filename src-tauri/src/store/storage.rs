//! Managed storage estimates and a single-use native cleanup proposal.
mod filesystem;
mod references;
#[cfg(test)]
mod tests;

use super::Store;
use crate::media::{self, checked_metadata};
use crate::model::{Error, Result};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use uuid::Uuid;

const JOURNAL: &str = ".storage-cleanup";
const PREVIEW_TTL: Duration = Duration::from_secs(120);
const MAX_CANDIDATES: usize = 96;

pub(crate) struct Session {
    epoch: Uuid,
    generation: u64,
    startup: Arc<OnceLock<Result<HashSet<Uuid>>>>,
    media_identity: Option<(u64, u64)>,
    opened: RefCell<HashSet<Uuid>>,
    pending: Option<Plan>,
    blocked: Option<&'static str>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Managed {
    id: Uuid,
    filename: String,
    name: String,
    kind: String,
    size: u64,
    // Schema 11 left pre-existing imports without a historical digest.
    checksum: Option<String>,
}

impl Managed {
    fn validate(&self) -> Result<()> {
        media::safe_filename(&self.id.to_string(), &self.filename)?;
        if self.size == 0
            || self.size > i64::MAX as u64
            || self.name != media::safe_name(&self.name)
            || !matches!(self.kind.as_str(), "file" | "image" | "audio")
            || self.checksum.as_ref().is_some_and(|hash| {
                hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            })
        {
            return Err(Error::File);
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Recovery {
    library: Uuid,
    managed: Managed,
}

struct Candidate {
    managed: Managed,
    modified: SystemTime,
}

pub(crate) struct Plan {
    token: Uuid,
    epoch: Uuid,
    expiry: Instant,
    candidates: Vec<Candidate>,
}

impl Plan {
    pub(crate) fn size(&self) -> (usize, u64) {
        (
            self.candidates.len(),
            self.candidates.iter().map(|c| c.managed.size).sum(),
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    total_bytes: Option<u64>,
    free_bytes: Option<u64>,
    categories: Categories,
    workspaces: Vec<Workspace>,
    shared_bytes: Option<u64>,
    unassigned_bytes: Option<u64>,
    partial: bool,
    cleanup: Preview,
}

#[derive(Serialize)]
struct Categories {
    database: Option<u64>,
    media: Option<u64>,
    chat: Option<u64>,
    other: Option<u64>,
    backups: Option<u64>,
}

#[derive(Serialize)]
struct Workspace {
    id: String,
    name: String,
    bytes: Option<u64>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    token: Option<Uuid>,
    bytes: Option<u64>,
    file_count: usize,
    total_bytes: Option<u64>,
    total_count: Option<usize>,
    blocked: Option<&'static str>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outcome {
    removed_bytes: u64,
    removed_files: usize,
    skipped_files: usize,
    failed_files: usize,
}

pub(crate) struct Inspection {
    root: PathBuf,
    epoch: Uuid,
    generation: u64,
    startup: HashSet<Uuid>,
    startup_blocked: Option<&'static str>,
    opened: HashSet<Uuid>,
}

pub(crate) struct Analysis {
    epoch: Uuid,
    generation: u64,
    report: Report,
    candidates: Vec<Candidate>,
}

impl Session {
    pub(crate) fn open(root: &Path, db: &Connection) -> Result<Self> {
        // A recovery problem leaves the library usable, with cleanup disabled.
        let startup = Arc::new(OnceLock::new());
        let media_identity = filesystem::MediaDirectory::open(root)
            .and_then(|directory| directory.identity())
            .ok();
        let blocked = if media_identity.is_some() && start_baseline(root, db, &startup).is_ok() {
            None
        } else {
            Some("incomplete")
        };
        Ok(Self {
            epoch: Uuid::new_v4(),
            generation: 0,
            startup,
            media_identity,
            opened: RefCell::default(),
            pending: None,
            blocked,
        })
    }

    pub(crate) fn restored(&mut self) {
        self.epoch = Uuid::new_v4();
        self.pending = None;
        self.blocked = Some("restart_required");
    }

    pub(crate) fn protect(&self, id: &str) {
        if let Ok(id) = Uuid::parse_str(id) {
            self.opened.borrow_mut().insert(id);
        }
    }

    pub(crate) fn inspect(&mut self, root: &Path) -> Inspection {
        self.pending = None;
        self.generation = self.generation.wrapping_add(1);
        let (startup, startup_blocked) = match self.startup.get() {
            Some(Ok(ids)) => (ids.clone(), None),
            Some(Err(_)) => (HashSet::new(), Some("incomplete")),
            None => (HashSet::new(), Some("busy")),
        };
        Inspection {
            root: root.into(),
            epoch: self.epoch,
            generation: self.generation,
            startup,
            startup_blocked,
            opened: self.opened.borrow().clone(),
        }
    }

    pub(crate) fn report(&mut self, mut analysis: Analysis, busy: bool) -> Report {
        analysis.report.cleanup.blocked = self.blocked.or_else(|| {
            if self.epoch != analysis.epoch {
                Some("restart_required")
            } else if busy || self.generation != analysis.generation {
                Some("busy")
            } else {
                analysis.report.cleanup.blocked
            }
        });
        let preview = &mut analysis.report.cleanup;
        if preview.blocked.is_none() {
            analysis
                .candidates
                .retain(|c| !self.opened.borrow().contains(&c.managed.id));
            if let Some(bytes) = analysis
                .candidates
                .iter()
                .try_fold(0u64, |sum, c| sum.checked_add(c.managed.size))
            {
                preview.total_bytes = Some(bytes);
                preview.total_count = Some(analysis.candidates.len());
                // Bound open file handles and durable recovery records in one
                // confirmation. Subsequent previews can reclaim another batch.
                analysis.candidates.truncate(MAX_CANDIDATES);
                preview.bytes = Some(analysis.candidates.iter().map(|c| c.managed.size).sum());
                preview.file_count = analysis.candidates.len();
                if preview.file_count > 0 {
                    let token = Uuid::new_v4();
                    preview.token = Some(token);
                    self.pending = Some(Plan {
                        token,
                        epoch: self.epoch,
                        expiry: Instant::now() + PREVIEW_TTL,
                        candidates: analysis.candidates,
                    });
                }
            } else {
                preview.blocked = Some("incomplete");
            }
        }
        analysis.report
    }

    pub(crate) fn take(&mut self, token: &str) -> Result<Plan> {
        let token = Uuid::parse_str(token).map_err(|_| Error::Conflict)?;
        let plan = self.pending.as_ref().ok_or(Error::Conflict)?;
        if plan.token != token || !self.valid(plan) {
            return Err(Error::Conflict);
        }
        self.pending.take().ok_or(Error::Conflict)
    }

    fn valid(&self, plan: &Plan) -> bool {
        self.blocked.is_none() && plan.epoch == self.epoch && plan.expiry > Instant::now()
    }
}

fn start_baseline(
    root: &Path,
    db: &Connection,
    result: &Arc<OnceLock<Result<HashSet<Uuid>>>>,
) -> Result<()> {
    recover(root, db)?;
    let snapshot =
        Connection::open_with_flags(root.join("plumb.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    snapshot.busy_timeout(Duration::from_secs(5))?;
    snapshot.execute_batch("BEGIN DEFERRED")?;
    // Pin the read snapshot before the app can accept its first edit.
    let has_assets: bool =
        snapshot.query_row("SELECT EXISTS(SELECT 1 FROM attachments)", [], |r| r.get(0))?;
    if !has_assets {
        let _ = result.set(Ok(HashSet::new()));
        return Ok(());
    }
    let result = Arc::clone(result);
    std::thread::Builder::new()
        .name("storage-baseline".into())
        .spawn(move || {
            let baseline = (|| {
                let assets = inventory(&snapshot)?;
                let uses = references::scan(&snapshot, assets.keys().copied())?;
                Ok(assets
                    .into_values()
                    .filter(|asset| asset.checksum.is_some() && !uses.contains_key(&asset.id))
                    .map(|asset| asset.id)
                    .collect())
            })();
            drop(snapshot);
            let _ = result.set(baseline);
        })?;
    Ok(())
}

fn inventory(db: &Connection) -> Result<BTreeMap<Uuid, Managed>> {
    let mut statement =
        db.prepare("SELECT id, name, filename, kind, size, sha256 FROM attachments")?;
    let mut rows = statement.query([])?;
    let mut inventory = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let raw_id: String = row.get(0)?;
        super::valid_id(&raw_id).map_err(|_| Error::Database)?;
        let id = Uuid::parse_str(&raw_id).map_err(|_| Error::Database)?;
        let managed = Managed {
            id,
            name: row.get(1)?,
            filename: row.get(2)?,
            kind: row.get(3)?,
            size: u64::try_from(row.get::<_, i64>(4)?).map_err(|_| Error::Database)?,
            checksum: row.get(5)?,
        };
        managed.validate()?;
        if inventory.insert(id, managed).is_some() {
            return Err(Error::Database);
        }
    }
    Ok(inventory)
}

fn sum_sizes(sizes: impl IntoIterator<Item = Option<u64>>) -> Option<u64> {
    sizes
        .into_iter()
        .try_fold(0u64, |sum, size| sum.checked_add(size?))
}

fn managed_files(path: &Path) -> Option<u64> {
    media::directory(path).ok()?;
    sum_sizes(fs::read_dir(path).ok()?.map(|entry| {
        let metadata = checked_metadata(&entry.ok()?.path()).ok()?;
        metadata.is_file().then_some(metadata.len())
    }))
}

fn root_sizes(root: &Path) -> Option<Categories> {
    media::directory(root).ok()?;
    let mut database = Some(0u64);
    let mut media = Some(0u64);
    let mut other = Some(0u64);
    for entry in fs::read_dir(root).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name();
        let bucket = match name.to_str() {
            Some(
                "plumb.sqlite3"
                | "plumb.sqlite3-wal"
                | "plumb.sqlite3-shm"
                | "plumb.sqlite3-journal",
            ) => &mut database,
            Some("media") => {
                media = managed_files(&entry.path());
                continue;
            }
            Some(JOURNAL) => {
                other = sum_sizes([other, managed_files(&entry.path())]);
                continue;
            }
            _ => {
                let path = entry.path();
                if path.symlink_metadata().ok()?.is_dir() {
                    continue;
                }
                &mut other
            }
        };
        let size = checked_metadata(&entry.path())
            .ok()
            .filter(|m| m.is_file())
            .map(|m| m.len());
        *bucket = sum_sizes([*bucket, size]);
    }
    // Chat BLOBs live in SQLite. User-selected backup directories are external.
    Some(Categories {
        database,
        media,
        chat: Some(0),
        other,
        backups: Some(0),
    })
}

impl Inspection {
    pub(crate) fn read(self) -> Result<Analysis> {
        let categories = root_sizes(&self.root).unwrap_or(Categories {
            database: None,
            media: None,
            chat: None,
            other: None,
            backups: None,
        });
        let total_bytes = sum_sizes([
            categories.database,
            categories.media,
            categories.chat,
            categories.other,
            categories.backups,
        ]);
        let free_bytes = filesystem::available(&self.root);
        let path = self.root.join("plumb.sqlite3");
        media::regular_file(&path)?;
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_secs(5))?;
        let tx = db.transaction()?;
        let mut workspaces = {
            let mut query = tx.prepare("SELECT id, name FROM workspaces ORDER BY name,id")?;
            let rows = query
                .query_map([], |row| {
                    Ok(Workspace {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        bytes: None,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let mut shared_bytes = None;
        let mut unassigned_bytes = None;
        let mut candidates = Vec::new();
        let complete = (|| -> Result<bool> {
            let assets = inventory(&tx)?;
            let uses = references::scan(&tx, assets.keys().copied())?;
            let mut counts = BTreeMap::<String, u64>::new();
            let mut shared = 0u64;
            let mut attributed = 0u64;
            let mut complete = total_bytes.is_some();
            for asset in assets.into_values() {
                let path = self.root.join("media").join(&asset.filename);
                let Some(meta) = checked_metadata(&path)
                    .ok()
                    .filter(|m| m.is_file() && m.len() == asset.size)
                else {
                    complete = false;
                    continue;
                };
                if let Some(use_) = uses.get(&asset.id) {
                    if use_.spaces.len() > 1 {
                        shared = shared.checked_add(asset.size).ok_or(Error::File)?;
                    } else if let Some(space) =
                        use_.spaces.iter().next().filter(|_| !use_.unassigned)
                    {
                        let count = counts.entry(space.clone()).or_default();
                        *count = count.checked_add(asset.size).ok_or(Error::File)?;
                        attributed = attributed.checked_add(asset.size).ok_or(Error::File)?;
                    }
                } else if asset.checksum.is_some()
                    && self.startup.contains(&asset.id)
                    && !self.opened.contains(&asset.id)
                {
                    candidates.push(Candidate {
                        managed: asset,
                        modified: meta.modified()?,
                    });
                }
            }
            if complete {
                let total_media = categories.media.ok_or(Error::File)?;
                unassigned_bytes = total_media
                    .checked_sub(attributed)
                    .and_then(|n| n.checked_sub(shared));
                if unassigned_bytes.is_none() {
                    return Ok(false);
                }
                shared_bytes = Some(shared);
                for space in &mut workspaces {
                    space.bytes = Some(counts.get(&space.id).copied().unwrap_or_default());
                }
            }
            Ok(complete)
        })()
        .unwrap_or(false);
        tx.commit()?;
        let cleanup = Preview {
            blocked: (!complete || free_bytes.is_none())
                .then_some("incomplete")
                .or(self.startup_blocked),
            ..Preview::default()
        };
        Ok(Analysis {
            epoch: self.epoch,
            generation: self.generation,
            report: Report {
                total_bytes,
                free_bytes,
                categories,
                workspaces,
                shared_bytes,
                unassigned_bytes,
                partial: !complete || free_bytes.is_none(),
                cleanup,
            },
            candidates,
        })
    }
}

fn library(db: &Connection) -> Result<Uuid> {
    let id: String = db.query_row("SELECT library FROM memory_state WHERE id=1", [], |row| {
        row.get(0)
    })?;
    Uuid::parse_str(&id).map_err(|_| Error::Database)
}

fn register(db: &Connection, asset: &Managed) -> Result<()> {
    db.execute(
        "INSERT INTO attachments(id,name,filename,kind,size,sha256) VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            asset.id.to_string(),
            asset.name,
            asset.filename,
            asset.kind,
            i64::try_from(asset.size).map_err(|_| Error::Database)?,
            asset.checksum
        ],
    )?;
    Ok(())
}

fn registered(db: &Connection, asset: &Managed) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM attachments WHERE id=?1 COLLATE NOCASE OR filename=?2 COLLATE NOCASE)",
        params![asset.id.to_string(), asset.filename],
        |r| r.get(0),
    )?)
}

fn recover(root: &Path, db: &Connection) -> Result<()> {
    let path = root.join(JOURNAL);
    match path.symlink_metadata() {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        result => {
            result?;
        }
    }
    let journal = filesystem::MediaDirectory::subdir(root, JOURNAL, false)?;
    let files = filesystem::MediaDirectory::open(root)?;
    let current_library = library(db)?;
    let tx = db.unchecked_transaction()?;
    let mut retired = Vec::new();
    for entry in fs::read_dir(path)? {
        let name = entry?.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name
            .strip_prefix(".stage-")
            .and_then(|stage| stage.strip_suffix(".partial"))
            .is_some_and(|id| super::valid_id(id).is_ok())
        {
            // Staging is never consulted by the transaction. A process can
            // leave this name before the durable marker was published.
            let file = journal.open_file(name)?;
            let metadata = file.metadata()?;
            if metadata.len() > 4096 {
                return Err(Error::File);
            }
            journal.remove(name, file, metadata.len(), metadata.modified()?)?;
            continue;
        }
        if !name.ends_with(".json") {
            continue;
        }
        let file = journal.open_file(name)?;
        let metadata = file.metadata()?;
        if metadata.len() > 4096 || retired.len() >= MAX_CANDIDATES {
            return Err(Error::File);
        }
        let marker: Recovery =
            serde_json::from_reader(file.try_clone()?).map_err(|_| Error::File)?;
        let asset = marker.managed;
        asset.validate()?;
        // A recovery marker always describes a verified removal candidate.
        let checksum = asset.checksum.as_deref().ok_or(Error::File)?;
        if marker.library != current_library || name != format!("{}.json", asset.id) {
            return Err(Error::File);
        }
        files.recover_held(&asset.filename, &journal)?;
        if !registered(&tx, &asset)? {
            match files.open_file(&asset.filename) {
                Err(Error::Missing) => {}
                Ok(file) if file.metadata()?.len() == asset.size => {
                    if media::digest(file)? != checksum {
                        return Err(Error::File);
                    }
                    register(&tx, &asset)?;
                }
                _ => return Err(Error::File),
            }
        }
        retired.push((name.to_owned(), file, metadata));
    }
    tx.commit()?;
    files.sync()?;
    for (name, file, metadata) in retired {
        journal.remove(&name, file, metadata.len(), metadata.modified()?)?;
    }
    journal.sync()
}

impl Store {
    pub(crate) fn reclaim(&mut self, plan: Plan) -> Result<Outcome> {
        if !self.storage.valid(&plan) {
            return Err(Error::Conflict);
        }
        let result = self.reclaim_confirmed(plan);
        if recover(&self.root, &self.db).is_err() {
            self.storage.blocked = Some("incomplete");
            self.storage.pending = None;
            if result.is_ok() {
                return Err(Error::File);
            }
        }
        result
    }

    fn reclaim_confirmed(&mut self, plan: Plan) -> Result<Outcome> {
        let media = filesystem::MediaDirectory::open(&self.root)?;
        if Some(media.identity()?) != self.storage.media_identity {
            return Err(Error::Conflict);
        }
        let journal = filesystem::MediaDirectory::subdir(&self.root, JOURNAL, true)?;
        let current_library = library(&self.db)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let assets = inventory(&tx)?;
        let uses = references::scan(&tx, assets.keys().copied())?;
        let mut outcome = Outcome::default();
        let mut ready = Vec::new();
        for candidate in plan.candidates {
            let asset = &candidate.managed;
            if self.storage.opened.borrow().contains(&asset.id)
                || assets.get(&asset.id) != Some(asset)
                || uses.contains_key(&asset.id)
            {
                outcome.skipped_files += 1;
                continue;
            }
            let check = (|| -> Result<File> {
                let checksum = asset.checksum.as_deref().ok_or(Error::Conflict)?;
                let file = media.open_file(&asset.filename)?;
                if file.metadata()?.len() != asset.size
                    || file.metadata()?.modified()? != candidate.modified
                    || media::digest(file.try_clone()?)? != checksum
                {
                    return Err(Error::Conflict);
                }
                let record = serde_json::to_vec(&Recovery {
                    library: current_library,
                    managed: asset.clone(),
                })
                .map_err(|_| Error::File)?;
                journal.write_marker(&format!("{}.json", asset.id), &record)?;
                Ok(file)
            })();
            match check {
                Ok(file) => {
                    let changed = tx.execute(
                        "DELETE FROM attachments WHERE id=?1 AND filename=?2",
                        params![asset.id.to_string(), asset.filename],
                    )?;
                    if changed != 1 {
                        return Err(Error::Conflict);
                    }
                    ready.push((candidate, file));
                }
                Err(Error::Conflict) => outcome.skipped_files += 1,
                Err(_) => outcome.failed_files += 1,
            }
        }
        #[cfg(test)]
        crate::tests::checkpoint("storage-reclaim-before-commit");
        tx.commit()?;
        #[cfg(test)]
        crate::tests::checkpoint("storage-reclaim-before-unlink");

        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let uses = references::scan(&tx, ready.iter().map(|(c, _)| c.managed.id))?;
        for (candidate, file) in ready {
            let asset = candidate.managed;
            let registered = registered(&tx, &asset)?;
            if registered || uses.contains_key(&asset.id) {
                if !registered {
                    register(&tx, &asset)?;
                }
                outcome.skipped_files += 1;
            } else if media
                .remove_media(
                    &asset.filename,
                    file,
                    asset.size,
                    candidate.modified,
                    &journal,
                )
                .is_ok()
            {
                outcome.removed_files += 1;
                outcome.removed_bytes += asset.size;
            } else {
                register(&tx, &asset)?;
                outcome.failed_files += 1;
            }
        }
        tx.commit()?;
        media.sync()?;
        journal.sync()?;
        Ok(outcome)
    }
}
