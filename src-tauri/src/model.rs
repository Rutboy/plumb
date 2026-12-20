use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Invalid,
    Missing,
    Conflict,
    NotEmpty,
    Database,
    File,
    Backup,
    TooLarge,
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
    Folder {
        id: String,
        parent_id: Option<String>,
        name: String,
        filter: Option<String>,
    },
    DeleteFolder {
        id: String,
    },
    CreateNote {
        id: String,
        folder_id: Option<String>,
        day: Option<String>,
        area: Option<String>,
        title: Option<String>,
    },
    SaveNote {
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
        id: String,
        folder_id: Option<String>,
        area: Option<String>,
    },
    TrashNote {
        id: String,
    },
    RestoreNote {
        id: String,
    },
    DeleteNote {
        id: String,
    },
    Board {
        id: String,
        name: String,
    },
    DeleteBoard {
        id: String,
    },
    Task {
        id: String,
        board_id: String,
        title: String,
        status: String,
        due_day: Option<String>,
        recurrence: Option<String>,
        next: Option<NextTask>,
    },
    DeleteTask {
        id: String,
    },
    Calendar {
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NextTask {
    pub id: String,
    pub day: String,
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
