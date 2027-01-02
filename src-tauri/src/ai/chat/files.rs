use super::*;
use crate::{ai::jobs::digest, media};
use std::io::Read;
use tauri_plugin_dialog::DialogExt;

const FORMATS: [&str; 15] = [
    "pdf", "docx", "txt", "md", "csv", "xlsx", "mp3", "m4a", "wav", "ogg", "webm", "mp4", "mov",
    "aac", "flac",
];
const INVALID: Error = Error::InvalidRequest;
const STALE: Error = Error::Changed;
static GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[derive(Deserialize, serde::Serialize, PartialEq, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Key {
    pub id: Uuid,
    pub version: String,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Add { ticket: Option<String> },
    List,
    Remove { file: Uuid },
    Retry { file: Uuid },
    Check { file: Uuid },
    Download { file: Uuid },
}
fn format(name: &str) -> Result<usize> {
    if name.encode_utf16().count() > 255
        || name.contains(['\\', '/', ':'])
        || name.chars().any(char::is_control)
    {
        return Err(INVALID);
    }
    FORMATS
        .iter()
        .position(|f| {
            name.rsplit_once('.')
                .is_some_and(|(stem, ext)| !stem.is_empty() && ext.eq_ignore_ascii_case(f))
        })
        .ok_or(INVALID)
}
pub(super) fn expire(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM chat_files WHERE turn IS NULL AND generated IS NULL AND created<=unixepoch()-86400
        AND NOT EXISTS(SELECT 1 FROM chat_speech_jobs WHERE file=chat_files.id)",[])?;
    Ok(())
}
const SELECT:&str="SELECT f.id,name,format,size,status,error,sha||':1:'||coalesce((SELECT sha FROM chat_extracts WHERE file=f.id),''),media,generated FROM chat_files f ";
fn list(db: &Connection, filter: &str, arg: Option<&str>) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(&format!(
        "{SELECT} WHERE {filter} ORDER BY f.rowid LIMIT 101"
    ))?;
    let rows = stmt.query_map([arg], |r| {
        let generated = r.get::<_, Option<String>>(8)?.is_some();
        Ok(json!({
            "id":r.get::<_,String>(0)?,
            "name":r.get::<_,String>(1)?,
            "format":r.get::<_,String>(2)?,
            "byteSize":r.get::<_,i64>(3)?,
            "status":r.get::<_,String>(4)?,
            "errorCode":r.get::<_,Option<String>>(5)?,
            "version":r.get::<_,String>(6)?,
            "media":r.get::<_,bool>(7)?,
            "generated":generated,
            "canDownload":generated
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
pub(super) fn draft(db: &Connection, id: Option<Uuid>) -> Result<Vec<Value>> {
    expire(db)?;
    list(
        db,
        "owner IS ? AND turn IS NULL AND generated IS NULL",
        id.map(|v| v.to_string()).as_deref(),
    )
}
pub(super) fn history(db: &Connection, row: &mut Value) -> Result<()> {
    let saved: Option<String> = db
        .query_row(
            "SELECT files FROM chat_snapshots WHERE turn=?",
            [row["turn"].as_str()],
            |r| r.get(0),
        )
        .optional()?;
    row["documents"] = match saved {
        Some(raw) => serde_json::from_str(&raw).map_err(|_| STALE)?,
        None => json!([]),
    };
    for doc in row["documents"].as_array_mut().ok_or(STALE)? {
        if let Some(index) = followup_index(db, doc["id"].as_str().ok_or(STALE)?)? {
            doc["followup"] = json!(index);
        }
    }
    row["generated"]=json!(list(db,"generated=? AND EXISTS(SELECT 1 FROM chat_runs WHERE id=f.generated AND status IN ('completed','failed','interrupted'))",row["run"].as_str())?);
    if row["text"] == " " && !row["documents"].as_array().unwrap().is_empty() {
        row["text"] = json!("")
    }
    Ok(())
}
fn keys(rows: &[Value]) -> Result<Vec<Key>> {
    rows.iter()
        .map(|r| {
            if r["status"] != "READY" {
                return Err(STALE);
            }
            Ok(Key {
                id: r["id"].as_str().ok_or(STALE)?.parse().map_err(|_| STALE)?,
                version: r["version"].as_str().ok_or(STALE)?.into(),
            })
        })
        .collect()
}
pub(super) fn adopt(
    db: &Connection,
    id: Option<Uuid>,
    conversation: &str,
    turn: &str,
    files: &[Key],
    retry: bool,
) -> Result<()> {
    if !retry {
        let rows = draft(db, id)?;
        if keys(&rows)? != files {
            return Err(STALE);
        }
        if files.is_empty() {
            return Ok(());
        }
        if db.query_row(
            "SELECT count(*) FROM chat_files WHERE owner=? AND turn IS NOT NULL",
            [conversation],
            |r| r.get::<_, i64>(0),
        )? + files.len() as i64
            > 100
        {
            return Err(Error::ContextLimit);
        }
        db.execute("UPDATE chat_files SET owner=?,turn=? WHERE owner IS ? AND turn IS NULL AND generated IS NULL",params![conversation,turn,id.map(|v|v.to_string())])?;
        db.execute(
            "INSERT INTO chat_snapshots VALUES(?,?)",
            params![turn, json!(rows).to_string()],
        )?;
    }
    for key in keys(&list(db, "turn=?", Some(turn))?)? {
        resolve(db, conversation, &key)?;
    }
    Ok(())
}
// Preserve earlier snapshot rows and version handles when extending a
// recording turn. The caller owns the transaction and the operation receipt.
pub(super) fn extend_turn(db: &Connection, run: &str, followup: &str, files: &[Key]) -> Result<()> {
    let (conversation, turn): (String, String) = db.query_row(
        "SELECT t.conversation,t.id FROM chat_turns t JOIN chat_runs r ON r.turn=t.id WHERE r.id=?",
        [run],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let owner = conversation.parse().map_err(|_| STALE)?;
    let mut added = draft(db, Some(owner))?;
    if keys(&added)? != files {
        return Err(STALE);
    }
    if files.is_empty() {
        return Ok(());
    }
    // A media tool may be reading a recording from an earlier turn.
    // In that case this text-only turn has no snapshot yet.
    let saved = db
        .query_row(
            "SELECT files FROM chat_snapshots WHERE turn=?",
            [&turn],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let mut rows = saved
        .as_deref()
        .map(snapshot)
        .transpose()?
        .unwrap_or_default();
    if rows != list(db, "turn=?", Some(&turn))? {
        return Err(STALE);
    }
    rows.append(&mut added);
    if rows.len() > 10
        || rows.iter().filter(|r| r["media"] == true).count() > 3
        || db.query_row(
            "SELECT count(*) FROM chat_files WHERE owner=? AND turn IS NOT NULL",
            [&conversation],
            |r| r.get::<_, i64>(0),
        )? + files.len() as i64
            > 100
    {
        return Err(Error::ContextLimit);
    }
    db.execute(
        "INSERT INTO chat_snapshots(turn,files) VALUES(?,?) ON CONFLICT(turn) DO UPDATE SET files=excluded.files",
        params![turn,json!(rows).to_string()],
    )?;
    for key in files {
        let file = key.id.to_string();
        if db.execute("UPDATE chat_files SET turn=? WHERE id=? AND owner=? AND turn IS NULL AND generated IS NULL AND status='READY'",params![turn,file,conversation])? != 1 {return Err(STALE)}
        resolve(db, &conversation, key)?;
        db.execute(
            "INSERT INTO chat_followup_files VALUES(?,?,?)",
            params![followup, file, key.version],
        )?;
    }
    Ok(())
}

// Number within this turn, including earlier attempts. Do not send local
// operation UUIDs to the renderer or provider.
fn followup_index(db: &Connection, file: &str) -> Result<Option<i64>> {
    Ok(db
        .query_row(
            "SELECT (SELECT count(*) FROM chat_followups u JOIN chat_runs r ON r.id=u.run
        WHERE r.turn=parent.turn AND u.rowid<item.rowid)
        FROM chat_followup_files f JOIN chat_followups item ON item.id=f.followup
        JOIN chat_runs parent ON item.run=parent.id WHERE f.file=?",
            [file],
            |r| r.get(0),
        )
        .optional()?)
}

pub(super) fn catalogue(db: &Connection, conversation: &str) -> Result<Vec<Value>> {
    let rows = list(db, "owner=? AND turn IS NOT NULL", Some(conversation))?;
    if rows.len() > 100 {
        return Err(Error::ContextLimit);
    }
    let mut data = vec![];
    for r in rows {
        let (seq,raw):(i64,String)=db.query_row("SELECT seq,files FROM chat_files f JOIN chat_turns t ON t.id=f.turn AND f.owner=t.conversation JOIN chat_snapshots s ON s.turn=t.id WHERE f.id=?",[r["id"].as_str()],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if !snapshot(&raw)?.contains(&r) {
            continue;
        }
        let mut item = json!({"attachmentId":r["id"],"version":r["version"],"name":r["name"],"format":r["format"],"media":r["media"],"turn":seq});
        if let Some(index) = followup_index(db, r["id"].as_str().ok_or(STALE)?)? {
            item["followup"] = json!(index);
        }
        data.push(item);
    }
    Ok(data)
}
fn snapshot(raw: &str) -> Result<Vec<Value>> {
    serde_json::from_str(raw).map_err(|_| STALE)
}
pub(super) fn original(db: &Connection, file: &str) -> Result<Vec<u8>> {
    let (size, sha, bytes): (i64, String, Vec<u8>) = db.query_row(
        "SELECT size,sha,bytes FROM chat_files JOIN chat_originals ON file=id WHERE id=?",
        [file],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if bytes.len() as i64 != size || digest(&bytes) != sha {
        return Err(STALE);
    }
    Ok(bytes)
}
pub(super) fn resolve(db: &Connection, conversation: &str, key: &Key) -> Result<(Value, Value)> {
    let (row, data) = binding(db, conversation, key)?;
    original(db, &key.id.to_string())?;
    Ok((row, data))
}

pub(super) fn speech_binding(
    db: &Connection,
    owner: Option<&str>,
    file: &str,
    version: &str,
) -> Result<Value> {
    let (turn, raw, hash, original): (Option<String>, String, String, String) = db
        .query_row(
            "SELECT f.turn,e.data,e.sha,f.sha FROM chat_files f JOIN chat_extracts e ON e.file=f.id
         WHERE f.id=? AND f.owner IS ? AND f.status='READY' AND f.media=1 AND f.generated IS NULL",
            params![file, owner],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or(STALE)?;
    if turn.is_some() {
        return binding(
            db,
            owner.ok_or(STALE)?,
            &Key {
                id: file.parse().map_err(|_| STALE)?,
                version: version.to_owned(),
            },
        )
        .map(|(_, manifest)| manifest);
    }
    if version != format!("{original}:1:{hash}") || digest(&raw) != hash {
        return Err(STALE);
    }
    let manifest: Value = serde_json::from_str(&raw).map_err(|_| STALE)?;
    if manifest["schemaVersion"] != 1 {
        return Err(STALE);
    }
    Ok(manifest)
}

// A streaming decoder pins verified bytes. Between parts recheck the binding
// and manifest without copying the entire recording back out of SQLite.
pub(super) fn binding(db: &Connection, conversation: &str, key: &Key) -> Result<(Value, Value)> {
    let file = key.id.to_string();
    let (owner,raw,data,sha):(String,String,String,String)=db.query_row("SELECT f.owner,s.files,e.data,e.sha FROM chat_files f JOIN chat_turns t ON f.turn=t.id AND f.owner=t.conversation JOIN chat_snapshots s ON s.turn=t.id JOIN chat_extracts e ON e.file=f.id WHERE f.id=? AND f.status='READY' AND f.generated IS NULL",[&file],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?.ok_or(STALE)?;
    if owner != conversation || digest(&data) != sha {
        return Err(STALE);
    }
    let row = list(db, "id=?", Some(&file))?.pop().ok_or(STALE)?;
    if row["version"] != key.version || !snapshot(&raw)?.contains(&row) {
        return Err(STALE);
    }
    let value: Value = serde_json::from_str(&data).map_err(|_| STALE)?;
    if value["schemaVersion"] != 1 {
        return Err(STALE);
    }
    Ok((row, value))
}
pub(crate) fn validate(db: &Connection) -> Result<()> {
    let mut stmt =
        db.prepare("SELECT id,name,format,owner,turn,generated,status,media FROM chat_files")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        let name: String = r.get(1)?;
        let kind = format(&name)?;
        if id.parse::<Uuid>().is_err()
            || FORMATS[kind].to_uppercase() != r.get::<_, String>(2)?
            || (kind >= 6) != r.get::<_, bool>(7)?
        {
            return Err(STALE);
        }
        original(db, &id)?;
        if let Some(turn) = r.get::<_, Option<String>>(4)? {
            let raw: String = db.query_row(
                "SELECT files FROM chat_snapshots WHERE turn=?",
                [&turn],
                |r| r.get(0),
            )?;
            let key = keys(&snapshot(&raw)?)?
                .into_iter()
                .find(|k| k.id.to_string() == id)
                .ok_or(STALE)?;
            resolve(db, &r.get::<_, String>(3)?, &key)?;
        } else if let Some(run) = r.get::<_, Option<String>>(5)? {
            if !db.prepare("SELECT 1 FROM chat_runs r JOIN chat_turns t ON t.id=r.turn WHERE r.id=? AND conversation=?")?.exists(params![run,r.get::<_,String>(3)?])?{return Err(STALE)}
        } else if r.get::<_, String>(6)? == "READY" {
            let (data, hash): (String, String) = db.query_row(
                "SELECT data,sha FROM chat_extracts WHERE file=?",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if digest(data) != hash {
                return Err(STALE);
            }
        }
    }
    let mut stmt = db.prepare("SELECT turn,files FROM chat_snapshots")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let rows = list(db, "turn=?", Some(&r.get::<_, String>(0)?))?;
        if rows.iter().filter(|r| r["media"] == true).count() > 3
            || rows != snapshot(&r.get::<_, String>(1)?)?
        {
            return Err(STALE);
        }
    }
    if db
        .prepare(
            "SELECT 1 FROM chat_stages s JOIN chat_files f ON f.id=s.file
       JOIN chat_runs r ON r.id=s.run JOIN chat_turns t ON t.id=r.turn
       LEFT JOIN chat_turns origin ON origin.id=f.turn
       WHERE f.turn IS NULL OR f.owner<>t.conversation OR origin.seq>t.seq",
        )?
        .exists([])?
    {
        return Err(STALE);
    }
    if db.prepare("SELECT 1 FROM chat_followup_files a JOIN chat_followups u ON u.id=a.followup
        JOIN chat_runs r ON r.id=u.run JOIN chat_files f ON f.id=a.file LEFT JOIN chat_extracts e ON e.file=a.file
        WHERE f.turn IS NOT r.turn OR a.version IS NOT (f.sha||':1:'||e.sha)")?.exists([])?{
        return Err(STALE);
    }
    let mut stmt = db.prepare("SELECT result,sha FROM chat_stages WHERE state='completed'")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        if digest(r.get::<_, String>(0)?) != r.get::<_, String>(1)? {
            return Err(STALE);
        }
    }
    super::speech_files::validate(db)?;
    Ok(())
}
pub(super) fn register(
    db: &Connection,
    id: Option<Uuid>,
    name: &str,
    bytes: &[u8],
) -> Result<String> {
    let kind = format(name)?;
    let media = kind >= 6;
    if bytes.is_empty() || bytes.len() > if media { 67108864 } else { 10485760 } {
        return Err(INVALID);
    }
    let rows = draft(db, id)?;
    if rows.len() >= 10 || media && rows.iter().filter(|r| r["media"] == true).count() >= 3 {
        return Err(Error::ContextLimit);
    }
    let file = Uuid::new_v4().to_string();
    db.execute("INSERT INTO chat_files(id,owner,name,format,media,size,sha,status,ticket,created) VALUES(?1,?2,?3,?4,?5,?6,?7,'PROCESSING',?1,coalesce((SELECT min(created) FROM chat_files WHERE owner IS ?2 AND turn IS NULL AND generated IS NULL AND NOT EXISTS(SELECT 1 FROM chat_speech_jobs WHERE file=chat_files.id)),unixepoch()))",params![file,id.map(|v|v.to_string()),name,FORMATS[kind].to_uppercase(),media,bytes.len() as i64,digest(bytes)])?;
    db.execute(
        "INSERT INTO chat_originals VALUES(?,?)",
        params![file, bytes],
    )?;
    Ok(file)
}
pub(super) fn publish(
    db: &Connection,
    file: &str,
    ticket: &str,
    result: std::result::Result<String, &str>,
) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    expire(&tx)?;
    if tx.execute(
        "UPDATE chat_files SET status=?,error=? WHERE id=? AND ticket=? AND status='PROCESSING'",
        params![
            if result.is_ok() { "READY" } else { "FAILED" },
            result.as_ref().err(),
            file,
            ticket
        ],
    )? != 1
    {
        return Err(STALE);
    }
    if let Ok(data) = result {
        tx.execute(
            "INSERT INTO chat_extracts VALUES(?,?,?)",
            params![file, data, digest(&data)],
        )?;
    }
    tx.commit()?;
    Ok(())
}
fn process(state: &AppState, file: &str, ticket: &str) -> Result<()> {
    let _guard = GATE.lock().map_err(|_| Error::Storage)?;
    let current = || {
        state.store().ok().is_some_and(|s|s.db.prepare("SELECT 1 FROM chat_files WHERE id=? AND ticket=? AND status='PROCESSING' AND created>unixepoch()-86400").and_then(|mut q|q.exists([file,ticket])).unwrap_or(false))
    };
    if !current() {
        return Err(STALE);
    }
    let (bytes, kind) = {
        let store = state.store().map_err(|_| STALE)?;
        let name: String =
            store
                .db
                .query_row("SELECT name FROM chat_files WHERE id=?", [file], |r| {
                    r.get(0)
                })?;
        (original(&store.db, file)?, format(&name)?)
    };
    let result = if kind < 6 {
        super::sandbox::parse(kind as u32, &bytes, current)
    } else {
        super::recordings::inspect(bytes, FORMATS[kind], current)
    };
    publish(&state.store().map_err(|_| STALE)?.db, file, ticket, result)
}
pub(super) fn command(app: &AppHandle, id: Option<Uuid>, op: Operation) -> Result<Value> {
    let state = app.state::<AppState>();
    let db = || state.store().map_err(|_| Error::Storage);
    let owner = id.map(|v| v.to_string());
    let mut queue = vec![];
    match op {
        Operation::List => {}
        Operation::Add { ticket } => {
            let paths = if let Some(token) = ticket {
                state
                    .dropped_files
                    .lock()
                    .map_err(|_| STALE)?
                    .remove(&token)
                    .ok_or(INVALID)?
            } else {
                app.dialog()
                    .file()
                    .add_filter("Chat", &FORMATS)
                    .blocking_pick_files()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|p| p.into_path().map_err(|_| INVALID))
                    .collect::<Result<Vec<_>>>()?
            };
            if paths.len() > 10 {
                return Err(INVALID);
            }
            static IMPORT: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = IMPORT.try_lock().map_err(|_| Error::Busy)?;
            let mut selected = vec![];
            let mut media_count = 0;
            for path in paths {
                let name = path.file_name().and_then(|v| v.to_str()).ok_or(INVALID)?;
                let max = if format(name)? < 6 {
                    10485760
                } else {
                    media_count += 1;
                    if media_count > 3 {
                        return Err(INVALID);
                    }
                    67108864
                };
                let mut bytes = vec![];
                media::regular_file(&path)
                    .map_err(|_| INVALID)?
                    .take(max + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| INVALID)?;
                if bytes.len() as u64 > max {
                    return Err(INVALID);
                }
                selected.push((name.to_owned(), bytes))
            }
            let store = db()?;
            let tx = store.db.unchecked_transaction()?;
            for (name, bytes) in selected {
                let file = register(&tx, id, &name, &bytes)?;
                queue.push((file.clone(), file))
            }
            tx.commit()?;
        }
        Operation::Remove { file } => {
            db()?.db.execute("DELETE FROM chat_files WHERE owner IS ? AND id=? AND turn IS NULL AND generated IS NULL",params![owner,file.to_string()])?;
        }
        Operation::Retry { file } => {
            let ticket = Uuid::new_v4().to_string();
            if db()?.db.execute("UPDATE chat_files SET ticket=?,status='PROCESSING',error=NULL,retries=retries+1,retried=unixepoch() WHERE id=? AND owner IS ? AND turn IS NULL AND generated IS NULL AND error IN ('SANDBOX','INTERRUPTED') AND retries<3 AND coalesce(retried,0)<=unixepoch()-60",params![ticket,file.to_string(),owner])?!=1{return Err(STALE)}
            queue.push((file.to_string(), ticket));
        }
        Operation::Check { file } | Operation::Download { file } => {
            let file = file.to_string();
            let get = || -> Result<Value> {
                let store = db()?;
                let row=list(&store.db,"id=? AND (turn IS NOT NULL OR generated IN(SELECT id FROM chat_runs WHERE status IN ('completed','failed','interrupted')))",Some(&file))?.pop().ok_or(STALE)?;
                if !store
                    .db
                    .prepare("SELECT 1 FROM chat_files WHERE owner=? AND id=?")?
                    .exists(params![owner, file])?
                {
                    return Err(STALE);
                }
                if row["generated"] != true {
                    let key = keys(std::slice::from_ref(&row))?.pop().ok_or(STALE)?;
                    binding(&store.db, owner.as_deref().ok_or(STALE)?, &key)?;
                }
                Ok(row)
            };
            let mut row = get()?;
            if matches!(op, Operation::Download { .. }) {
                let name = row["name"].as_str().ok_or(STALE)?;
                format(name)?;
                if let Some(path) = app.dialog().file().set_file_name(name).blocking_save_file() {
                    if get()? != row {
                        return Err(STALE);
                    }
                    let store = db()?;
                    let bytes = original(&store.db, &file)?;
                    store
                        .write_export(&path.into_path().map_err(|_| INVALID)?, bytes.as_slice())
                        .map_err(|_| Error::Storage)?;
                }
            } else {
                row["canDownload"] = json!(original(&db()?.db, &file).is_ok())
            }
            return Ok(row);
        }
    }
    if !queue.is_empty() {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = handle.state::<AppState>();
            for (file, ticket) in queue {
                if process(&state, &file, &ticket).is_err() {
                    if let Ok(store) = state.store() {
                        let _ = publish(&store.db, &file, &ticket, Err("INTERRUPTED"));
                    }
                }
            }
        });
    }
    let result = draft(&db()?.db, id)?;
    Ok(json!(result))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{library, send};
    use super::*;
    #[test]
    fn approved_files_are_scoped_versioned_and_restorable() {
        let (dir, mut store) = library();
        let run = Uuid::new_v4();
        let id = run.to_string();
        let file;
        {
            let db = &store.db;
            change(db, Command::Web { enabled: true }).unwrap();
            let bytes = b"column;amount\nsecret;42";
            file = register(db, None, "table.csv", bytes).unwrap();
            let extract = super::super::sandbox::parse(4, bytes, || true).unwrap();
            publish(db, &file, &file, Ok(extract)).unwrap();
            let keys = keys(&draft(db, None).unwrap()).unwrap();
            let mut cmd = send(run, true);
            if let Command::Send { files, text, .. } = &mut cmd {
                *files = keys.clone();
                text.clear()
            }
            assert_eq!(admit(db, cmd, Provider::OpenAI).unwrap(), id);
            assert!(draft(db, None).unwrap().is_empty());
            assert!(resolve(db, "other", &keys[0]).is_err());
            assert_eq!(rows(db, &id, i64::MAX).unwrap()[0]["text"], "");
            let body = provider::request(db, &id, Provider::OpenAI, true).unwrap();
            assert!(!body.to_string().contains("secret"));
            let args = json!({"attachmentId":file,"version":keys[0].version});
            let mut evidence = context::Evidence {
                conversation: id.clone(),
                ..Default::default()
            };
            let table = documents::read(db, &id, "analyze_table", &args, &mut evidence).unwrap();
            assert_eq!(table["rows"][0][1], 42);
            assert!(
                documents::search(db, &id, Provider::OpenAI, &json!({}), &mut evidence).is_err()
            );
            let projection = documents::search(
                db,
                &id,
                Provider::OpenAI,
                &json!({"attachments":[args]}),
                &mut evidence,
            )
            .unwrap()
            .to_string();
            assert!(
                projection.contains("secret")
                    && !projection.contains(&file)
                    && !projection.contains(&keys[0].version)
            );
            assert!(publish(db, &file, &file, Ok("{}".into())).is_err());
            finish(db, &id, "stopped", None).unwrap();
        }
        let backup = store.backup(dir.path()).unwrap();
        store
            .db
            .execute("UPDATE chat_originals SET bytes=x'01'", [])
            .unwrap();
        assert!(store.backup(dir.path()).is_err());
        store.restore(&backup).unwrap();
        validate(&store.db).unwrap();
        change(&store.db, Command::Delete { id: run }).unwrap();
        assert!(original(&store.db, &file).is_err());
    }
    #[test]
    fn comparison_binds_two_versions_and_web_refuses_overflow() {
        let (_dir, store) = library();
        let db = &store.db;
        change(db, Command::Web { enabled: true }).unwrap();
        for text in ["first".to_string(), "second".repeat(1100)] {
            let file = register(db, None, "same.md", text.as_bytes()).unwrap();
            let data = sandbox::parse(3, text.as_bytes(), || true).unwrap();
            publish(db, &file, &file, Ok(data)).unwrap();
        }
        let keys = keys(&draft(db, None).unwrap()).unwrap();
        let run = Uuid::new_v4();
        let mut cmd = send(run, true);
        if let Command::Send { files, .. } = &mut cmd {
            *files = keys.clone()
        }
        let id = admit(db, cmd, Provider::OpenAI).unwrap();
        let select = |k: &Key| json!({"attachmentId":k.id,"version":k.version});
        let mut args = select(&keys[0]);
        args["also"] = json!([select(&keys[1])]);
        let mut evidence = context::Evidence {
            conversation: id.clone(),
            ..Default::default()
        };
        let mut budget = 12;
        let output =
            documents::batch(db, &id, "read_document", &args, &mut evidence, &mut budget).unwrap();
        assert_eq!(output["documents"][1]["nextTextOffset"], 4000);
        assert_eq!(output["documents"][1]["truncated"], true);
        assert_eq!(output["documents"][0]["sections"][0]["text"], "first");
        assert_ne!(evidence.sources[0]["id"], evidence.sources[1]["id"]);
        assert_eq!(budget, 10);
        let web = json!({"attachments":[select(&keys[0]),select(&keys[1])]});
        assert_eq!(
            documents::search(db, &id, Provider::OpenAI, &web, &mut evidence),
            Err(Error::WebLimit)
        );
        let mut bad = keys[0].clone();
        bad.version = keys[1].version.clone();
        assert!(resolve(db, &id, &bad).is_err());
        assert!(
            documents::selection(&json!({"attachments":[select(&keys[0]),select(&keys[0])]}))
                .is_err()
        );
        assert!(change(
            db,
            Command::Scope {
                id: run,
                scope: "ALL_SPACES".into(),
                revision: 1
            }
        )
        .is_err());
        db.execute(
            "UPDATE chat_extracts SET data='{}' WHERE file=?",
            [keys[1].id.to_string()],
        )
        .unwrap();
        assert!(evidence.check(db).is_err());
    }
    #[test]
    fn mixed_draft_limits_and_cancel_before_publish() {
        let (_dir, store) = library();
        let db = &store.db;
        let wav = crate::ai::decode::wav(&[1; 160]);
        for _ in 0..3 {
            register(db, None, "sample.wav", &wav).unwrap();
        }
        assert!(register(db, None, "fourth.wav", &wav).is_err());
        for _ in 0..7 {
            register(db, None, "name.md", b"doc").unwrap();
        }
        assert!(register(db, None, "extra.txt", b"one").is_err());
        let id = draft(db, None).unwrap()[0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        db.execute("DELETE FROM chat_files WHERE id=?", [&id])
            .unwrap();
        assert!(publish(db, &id, &id, Ok("{}".into())).is_err());
        assert!(original(db, &id).is_err());
        assert!(register(db, None, "../outside.txt", b"x").is_err());
        assert!(register(db, None, "macro.xlsm", b"x").is_err());
    }
    #[test]
    fn late_completion_and_expiry_preserve_text() {
        let (_dir, store) = library();
        let db = &store.db;
        change(
            db,
            Command::Draft {
                id: None,
                text: "keep".into(),
            },
        )
        .unwrap();
        let id = register(db, None, "one.md", b"A").unwrap();
        db.execute("UPDATE chat_files SET created=unixepoch()-86400", [])
            .unwrap();
        assert!(draft(db, None).unwrap().is_empty());
        assert!(publish(db, &id, &id, Ok("{}".into())).is_err());
        assert_eq!(
            change(
                db,
                Command::Read {
                    id: None,
                    before: None
                }
            )
            .unwrap()["draft"],
            "keep"
        );
    }
}
