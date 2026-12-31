//! Metadata selections stream the authorized filtered rows. Only the requested
//! page, bounded grouping state, and a digest of the complete selection remain.
use super::{string, Error, Query, Result, Scope};
use jiff::{civil::DateTime, tz::TimeZone, Timestamp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

const PAGE_BYTES: usize = 22_000;
const MAX_GROUPS: usize = 30_000;
const MAX_DISTINCT_TITLES: usize = 30_000;

pub(super) fn directed(args: &Value) -> bool {
    args["direction"].is_string() || args["day"].is_string()
}

const CREATED: (&str, &str) = ("createdFrom", "createdBefore");
const MODIFIED: (&str, &str) = ("modifiedFrom", "modifiedBefore");
const JOURNAL: (&str, &str) = ("journalFrom", "journalBefore");

pub(super) fn date_key(key: &str) -> bool {
    [CREATED, MODIFIED, JOURNAL]
        .iter()
        .any(|&(from, before)| key == from || key == before)
}

pub(super) fn note_dates(args: &Value) -> bool {
    [CREATED, MODIFIED]
        .iter()
        .any(|&(from, before)| args[from].is_string() || args[before].is_string())
}

pub(super) fn journal_dates(args: &Value) -> bool {
    args[JOURNAL.0].is_string() || args[JOURNAL.1].is_string()
}

#[derive(Clone, Debug)]
pub(super) struct DateBounds {
    pub created: (Option<String>, Option<String>),
    pub modified: (Option<String>, Option<String>),
}

impl DateBounds {
    pub fn parse(kind: &str, zone: &str, args: &Value) -> Result<Self> {
        for (from, before) in [CREATED, MODIFIED, JOURNAL] {
            if let (Some(from), Some(before)) = (args[from].as_str(), args[before].as_str()) {
                if from >= before {
                    return Err(Error::Invalid);
                }
            }
        }
        let sort = string(args, "sort");
        let timestamps = note_dates(args) || matches!(sort, "created_desc" | "updated_desc");
        if timestamps && !matches!(kind, "note" | "card")
            || (journal_dates(args) || sort == "date_desc") && kind != "journal"
        {
            return Err(Error::Invalid);
        }
        let midnight = |key| -> Result<Option<String>> {
            args[key]
                .as_str()
                .map(|day| {
                    let civil: DateTime = format!("{day}T00:00:00")
                        .parse()
                        .map_err(|_| Error::Invalid)?;
                    // This is the same Jiff civil-to-instant policy used for
                    // calendar boundaries. Every midnight has whole seconds.
                    let instant = TimeZone::get(zone)
                        .and_then(|zone| zone.to_timestamp(civil))
                        .map_err(|_| Error::Invalid)?;
                    Ok(instant.strftime("%Y-%m-%dT%H:%M:%S.000Z").to_string())
                })
                .transpose()
        };
        Ok(Self {
            created: (midnight(CREATED.0)?, midnight(CREATED.1)?),
            modified: (midnight(MODIFIED.0)?, midnight(MODIFIED.1)?),
        })
    }

    pub fn missing_filter_date(&self, created: Option<&str>, modified: Option<&str>) -> bool {
        created.is_none() && (self.created.0.is_some() || self.created.1.is_some())
            || modified.is_none() && (self.modified.0.is_some() || self.modified.1.is_some())
    }
}

pub(super) fn local_date(ts: Option<&str>, zone: Option<&TimeZone>) -> Result<Option<String>> {
    ts.zip(zone)
        .map(|(raw, zone)| {
            raw.parse::<Timestamp>()
                .map(|stamp| stamp.to_zoned(zone.clone()).date().to_string())
                .map_err(|_| Error::Invalid)
        })
        .transpose()
}

pub(super) fn binding(
    scope: &Scope,
    name: &str,
    spaces: &[String],
    args: &Value,
    limit: usize,
) -> String {
    let mut ceiling = scope.spaces.clone();
    ceiling.sort_unstable();
    let mut narrowed = spaces.to_vec();
    narrowed.sort_unstable();
    let parameters = args
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, v)| !matches!(k.as_str(), "cursor" | "limit") && !v.is_null())
        .collect::<BTreeMap<_, _>>();
    crate::ai::jobs::digest(
        json!([
            1,
            name,
            ceiling,
            narrowed,
            scope.today,
            scope.zone,
            limit,
            parameters
        ])
        .to_string(),
    )
}

pub(super) fn position(cursor: &Value, tasks: bool) -> Result<(usize, Option<String>)> {
    if cursor.is_null() || cursor == 0 {
        return Ok((0, None));
    }
    let (position, stamp) = cursor
        .as_str()
        .filter(|raw| raw.len() <= 140)
        .and_then(|raw| raw.strip_prefix("1:"))
        .and_then(|raw| raw.rsplit_once(':'))
        .ok_or(Error::Invalid)?;
    let (offset, after) = if tasks {
        let (offset, key) = position.split_once(':').ok_or(Error::Invalid)?;
        (offset, Some(key.to_owned()))
    } else {
        (position, None)
    };
    let position: usize = offset.parse().map_err(|_| Error::Invalid)?;
    if position == 0
        || position.to_string() != offset
        || stamp.len() != 64
        || !stamp
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::Invalid);
    }
    Ok((position, after))
}

fn hash_item(hash: &mut Sha256, item: &Value) -> usize {
    let raw = item.to_string();
    hash.update((raw.len() as u64).to_le_bytes());
    hash.update(raw.as_bytes());
    raw.len()
}

pub(super) fn rows_digest(items: &[Value], accuracy: &str) -> Result<String> {
    let mut hash = Sha256::new();
    for item in items {
        hash_item(&mut hash, item);
    }
    hash.update(accuracy.as_bytes());
    crate::media::digest_hex(hash)
}

pub(super) fn verify_cursor(q: &Query, stamp: &str) -> Result<()> {
    if q.skip != 0 && q.args["cursor"] != cursor(&q.binding, stamp, q.skip, q.after_task.as_deref())
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(super) fn cursor(binding: &str, stamp: &str, offset: usize, after: Option<&str>) -> String {
    let position = after.map_or_else(|| offset.to_string(), |key| format!("{offset}:{key}"));
    let digest = crate::ai::jobs::digest(format!("{binding}:{stamp}:{position}"));
    format!("1:{position}:{digest}")
}

// ISO civil dates sort lexically. Undated tasks follow all dated tasks.
pub(super) fn task_key(item: &Value) -> String {
    format!(
        "{}/{}",
        item["effectiveDate"].as_str().unwrap_or("~"),
        string(item, "id")
    )
}

struct Page {
    skip: usize,
    limit: usize,
    position: usize,
    bytes: usize,
    overflow: bool,
    items: Vec<Value>,
}

impl Page {
    fn new(q: &Query) -> Self {
        Self {
            skip: q.skip,
            limit: q.limit,
            position: 0,
            bytes: 0,
            overflow: false,
            items: vec![],
        }
    }

    fn push(&mut self, item: Value, bytes: usize) {
        let position = self.position;
        self.position += 1;
        if position < self.skip || self.items.len() == self.limit || self.overflow {
            return;
        }
        if self.bytes + bytes > PAGE_BYTES {
            self.overflow = true;
            return;
        }
        self.bytes += bytes;
        self.items.push(item);
    }
}

pub(super) struct Selection {
    page: Page,
    after_task: Option<String>,
    tasks: BTreeMap<String, (Value, usize)>,
    preceding_tasks: usize,
    aggregate: bool,
    group_by: String,
    groups: BTreeMap<Option<String>, usize>,
    titles: HashMap<String, Value>,
    ambiguous: bool,
    hash: Sha256,
    count: usize,
    excessive_groups: bool,
}

impl Selection {
    pub fn new(q: &Query) -> Self {
        Self {
            page: Page::new(q),
            after_task: q.after_task.clone(),
            tasks: BTreeMap::new(),
            preceding_tasks: 0,
            aggregate: q.name == "aggregate_entities",
            group_by: string(&q.args, "groupBy").to_owned(),
            groups: BTreeMap::new(),
            titles: HashMap::new(),
            ambiguous: false,
            hash: Sha256::new(),
            count: 0,
            excessive_groups: false,
        }
    }

    pub fn add(&mut self, item: Value) {
        let len = hash_item(&mut self.hash, &item);
        self.count += 1;
        if !self.aggregate {
            if !self.ambiguous {
                let title = string(
                    &item,
                    if item["kind"] == "task" {
                        "text"
                    } else {
                        "title"
                    },
                );
                if !title.is_empty() {
                    let name = title.to_lowercase();
                    if let Some(id) = self.titles.get(&name) {
                        self.ambiguous = id != &item["id"];
                    } else if self.titles.len() == MAX_DISTINCT_TITLES {
                        // The search cannot certify title uniqueness after this
                        // bound. Its record coverage remains independently exact.
                        self.ambiguous = true;
                    } else {
                        self.titles.insert(name, item["id"].clone());
                    }
                }
            }
            if item["kind"] == "task" {
                // Source order is unrelated to due dates. Keep at most one
                // page after the last issued key, still hashing every match.
                let key = task_key(&item);
                if self.after_task.as_ref().is_some_and(|after| key <= *after) {
                    self.preceding_tasks += 1;
                } else {
                    self.tasks.insert(key, (item, len));
                    if self.tasks.len() > self.page.limit {
                        self.tasks.pop_last();
                    }
                }
            } else {
                self.page.push(item, len);
            }
        } else if !self.group_by.is_empty() {
            let key = match self.group_by.as_str() {
                "space" => item["spaceId"].as_str(),
                "folder" => item["folderId"].as_str(),
                "column" => item["columnId"].as_str(),
                "period" => item["day"].as_str().or_else(|| item["localDate"].as_str()),
                "status" => item["status"].as_str(),
                "plannedDate" => item["effectiveDate"].as_str(),
                "sourceType" => Some(if item["day"].is_null() {
                    "NOTE"
                } else {
                    "JOURNAL"
                }),
                "recurring" => Some(if item["recurrence"].is_null() {
                    "no"
                } else {
                    "yes"
                }),
                _ => None,
            }
            .map(str::to_owned);
            if let Some(count) = self.groups.get_mut(&key) {
                *count += 1;
            } else if self.groups.len() >= MAX_GROUPS {
                self.excessive_groups = true;
            } else {
                self.groups.insert(key, 1);
            }
        }
    }

    pub fn finish(
        mut self,
        q: &Query,
        columns: BTreeMap<String, Value>,
        partial: bool,
        unknown_dates: bool,
    ) -> Result<Value> {
        if self.group_by == "column" {
            // Note/card aggregates describe the board layout. Task aggregates
            // describe only tasks that satisfy the requested filters.
            if q.kind != "task" && q.args["unassigned"] != true {
                for id in columns.keys() {
                    self.groups.entry(Some(id.clone())).or_insert(0);
                }
            }
            self.hash.update(json!(columns).to_string().as_bytes());
        }
        let coverage = if partial || self.excessive_groups {
            Some("RESOURCE_OR_DATA_LIMIT")
        } else if unknown_dates {
            Some("UNKNOWN_DATES")
        } else {
            None
        };
        let exact = coverage.is_none();
        let accuracy = if exact { "EXACT" } else { "PARTIAL" };
        self.hash.update([u8::from(unknown_dates), u8::from(exact)]);
        let stamp = crate::media::digest_hex(self.hash)?;
        verify_cursor(q, &stamp)?;
        if self.aggregate {
            let total = json!({
                "kind":"aggregate", "count":exact.then_some(self.count),
                "accuracy":accuracy, "selection":q.args
            });
            let len = total.to_string().len();
            self.page.push(total, len);
            for (key, count) in self.groups {
                let label = key.as_ref().and_then(|id| columns.get(id));
                let mut item = json!({
                    "kind":"aggregate", "group":key, "label":label, "count":exact.then_some(count),
                    "accuracy":accuracy, "selection":q.args
                });
                // A missing date can change the total. Preserve the observed
                // subtotal only for an actual day after a complete scan.
                if coverage == Some("UNKNOWN_DATES") && self.group_by == "period" && key.is_some() {
                    item["knownCount"] = json!(count);
                }
                let len = item.to_string().len();
                self.page.push(item, len);
            }
        }
        let task_page = q.kind == "task" && !self.aggregate;
        if task_page {
            if self.preceding_tasks != q.skip {
                return Err(Error::Conflict);
            }
            self.page.position = q.skip;
            for (item, len) in self.tasks.into_values() {
                self.page.push(item, len);
            }
            self.page.position = self.count;
        }
        if self.page.overflow && self.page.items.is_empty() {
            return Err(Error::TooLarge);
        }
        if q.skip > 0 && q.skip >= self.page.position {
            return Err(Error::Conflict);
        }
        let next = q.skip + self.page.items.len();
        let more = next < self.page.position;
        let after = self
            .page
            .items
            .last()
            .filter(|_| task_page && more)
            .map(task_key);
        let mut result = json!({
            "accuracy":accuracy, "items":self.page.items,
            "nextCursor":more.then(|| cursor(&q.binding, &stamp, next, after.as_deref())),
            "hasMore":more, "complete":exact && q.skip == 0 && !more,
            "ambiguousTitles":self.ambiguous, "selectionDigest":stamp
        });
        if let Some(coverage) = coverage {
            result["coverageLimit"] = json!(coverage);
        }
        Ok(result)
    }
}
