use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Invalid,
    Missing,
    Conflict,
    SpaceNameConflict,
    NotEmpty,
    Database,
    File,
    Backup,
    TooLarge,
    AudioInvalid,
    AudioUnsupported,
    AudioNoTrack,
    AudioCancelled,
    AudioTimeout,
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum HistoryRequest {
    Page { before: Option<i64> },
    Snapshot { revision: i64 },
}

#[derive(Deserialize, serde::Serialize)]
pub enum WikiBindingKind {
    #[serde(rename = "WIKI")]
    Wiki,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiBinding {
    pub kind: WikiBindingKind,
    pub ordinal: usize,
    pub target_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRenameEdit {
    pub ordinal: usize,
    pub from: usize,
    pub to: usize,
    pub expected: String,
    pub replacement: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRenameSource {
    pub id: String,
    pub revision: i64,
    pub edits: Vec<WikiRenameEdit>,
    pub links: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRenamePlan {
    pub token: String,
    pub sources: Vec<WikiRenameSource>,
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        match error {
            rusqlite::Error::QueryReturnedNoRows => Self::Missing,
            rusqlite::Error::SqliteFailure(code, _)
                if code.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                Self::Conflict
            }
            _ => Self::Database,
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::File
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventInput {
    pub id: String,
    pub calendar_id: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub all_day: bool,
    pub location: String,
    pub description: String,
    pub note_id: Option<String>,
    pub import_key: Option<String>,
    pub time_zone: Option<String>,
    pub details: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Mutation {
    Workspace {
        id: String,
        name: String,
    },
    Settings {
        language: String,
        theme: String,
    },
    DefaultWorkspace {
        id: String,
    },
    Folder {
        wiki_rename: Option<WikiRenamePlan>,
        id: String,
        parent_id: Option<String>,
        name: String,
        filter: Option<String>,
        #[serde(default)]
        board: bool,
    },
    DeleteWorkspace {
        id: String,
    },
    MoveFolder {
        wiki_rename: Option<WikiRenamePlan>,
        id: String,
        parent_id: Option<String>,
        area: Option<String>,
        destination: Option<String>,
    },
    FolderExpanded {
        id: String,
        expanded: bool,
    },
    FolderView {
        id: String,
        view_mode: String,
    },
    Kanban {
        folder_id: String,
        action: BoardAction,
    },
    DeleteFolder {
        #[serde(default)]
        recursive: bool,
        id: String,
    },
    CreateNote {
        id: String,
        folder_id: Option<String>,
        day: Option<String>,
        area: Option<String>,
        title: Option<String>,
    },
    SaveChatNote {
        id: String,
        answer: String,
        folder_id: Option<String>,
        title: String,
        markdown: String,
        tags: Vec<String>,
        links: Vec<String>,
    },
    RecoverDraft {
        id: String,
        title: String,
        markdown: String,
        tags: Vec<String>,
        links: Vec<String>,
    },
    RepairReferences {
        id: String,
        revision: i64,
        tags: Vec<String>,
        links: Vec<String>,
    },
    IndexChecklist {
        id: String,
        revision: i64,
        count: usize,
    },
    ChecklistChange {
        changes: Vec<ChecklistChange>,
    },
    KeepSaved {
        id: String,
        revision: i64,
        task_epoch: i64,
        title: String,
        markdown: String,
        wiki_bindings: Vec<WikiBinding>,
    },
    SaveNote {
        expected_wiki_token: Option<String>,
        task_epoch: Option<i64>,
        checklist: Option<Vec<ChecklistEntry>>,
        id: String,
        revision: i64,
        title: String,
        markdown: String,
        tags: Vec<String>,
        links: Vec<String>,
        wiki_bindings: Option<Vec<WikiBinding>>,
        wiki_rename: Option<WikiRenamePlan>,
    },
    MoveNote {
        wiki_rename: Option<WikiRenamePlan>,
        destination: Option<String>,
        id: String,
        folder_id: Option<String>,
        area: Option<String>,
    },
    TrashNote {
        id: String,
    },
    MoveEvent {
        id: String,
        previous_start: String,
        previous_end: String,
        time_zone: Option<String>,
        start: String,
        end: String,
        all_day: bool,
    },
    MergeJournal {
        epoch: i64,
        source_epoch: i64,
        checklist: Vec<ChecklistEntry>,
        id: String,
        target: String,
        revision: i64,
        mode: String,
        tags: Vec<String>,
        links: Vec<String>,
        wiki_bindings: Vec<WikiBinding>,
    },
    RestoreNote {
        id: String,
    },
    DeleteNote {
        id: String,
    },
    ImportCalendar {
        space_ids: Option<Vec<String>>,
        color: String,
        id: String,
        name: String,
        events: Vec<EventInput>,
    },
    UnlinkMeetingNote {
        id: String,
        note_id: String,
    },
    CreateSeries {
        event: EventInput,
        series_id: String,
        definition: serde_json::Value,
    },
    SetRecurrence {
        id: String,
        definition: Option<serde_json::Value>,
    },
    DeleteSeries {
        id: String,
    },
    MaterializeMeetings {
        occurrences: Vec<Occurrence>,
    },
    MeetingFolder {
        id: Option<String>,
    },
    DismissAudioEntry {
        id: String,
    },
    LinkMeetingNote {
        #[serde(default)]
        audio: bool,
        id: String,
        note_id: String,
        title: Option<String>,
    },
    Calendar {
        space_ids: Option<Vec<String>>,
        color: Option<String>,
        description: Option<String>,
        id: String,
        name: String,
    },
    DeleteCalendar {
        id: String,
    },
    Event {
        event: EventInput,
    },
    ImportEvents {
        events: Vec<EventInput>,
    },
    DeleteEvent {
        id: String,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub filename: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum BoardAction {
    AddColumn {
        id: String,
        name: String,
    },
    RenameColumn {
        id: String,
        name: String,
    },
    OrderColumn {
        id: String,
        before_id: Option<String>,
    },
    DeleteColumn {
        id: String,
    },
    CreateCard {
        id: String,
        column_id: String,
        title: String,
    },
    MoveCard {
        id: String,
        column_id: Option<String>,
        before_id: Option<String>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistEntry {
    pub id: String,
    pub planned_date: Option<String>,
    pub recurrence: Option<serde_json::Value>,
    pub occurrence_date: Option<String>,
    pub series_id: Option<String>,
    pub next_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChecklistChange {
    pub id: String,
    pub day: Option<String>,
    pub revision: i64,
    pub epoch: i64,
    pub create: bool,
    pub markdown: String,
    pub tags: Vec<String>,
    pub links: Vec<String>,
    pub wiki_bindings: Vec<WikiBinding>,
    pub checklist: Vec<ChecklistEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Occurrence {
    pub series_id: String,
    pub revision: i64,
    pub slot: String,
    pub start: String,
    pub end: String,
}
