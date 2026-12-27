use super::{changed, exists, valid_day};
use crate::model::{Error, Occurrence, Result};
use rusqlite::{params, OptionalExtension, Transaction};
use serde_json::Value;
use uuid::Uuid;

pub(crate) fn validate_links(tx: &Transaction) -> Result<()> {
    let mut definitions = tx.prepare("SELECT definition FROM meeting_series")?;
    for row in definitions.query_map([], |r| r.get::<_, String>(0))? {
        let definition = serde_json::from_str(&row?).map_err(|_| Error::Backup)?;
        validate(tx, &definition).map_err(|_| Error::Backup)?;
    }
    if exists(tx,"SELECT EXISTS(
        SELECT 1 FROM calendar_links l JOIN calendars c ON c.id=l.calendar_id WHERE c.workspace_id=l.workspace_id
        UNION ALL SELECT 1 FROM meeting_slots s JOIN meeting_series r ON s.series_id=r.id
          JOIN events e ON e.id=s.event_id WHERE r.calendar_id<>e.calendar_id
    )",[])?{return Err(Error::Conflict)}
    Ok(())
}
pub(super) fn link(tx: &Transaction, ws: &str, event: &str, note: &str) -> Result<()> {
    if !exists(tx,"SELECT EXISTS(SELECT 1 FROM active_events e JOIN calendar_spaces c ON c.calendar_id=e.calendar_id JOIN notes n ON n.workspace_id=c.workspace_id WHERE e.id=?1 AND n.id=?2 AND n.workspace_id=?3 AND n.deleted_at IS NULL AND n.day IS NULL AND n.area='notes')",params![event,note,ws])?{return Err(Error::Invalid)}
    tx.execute(
        "INSERT OR IGNORE INTO meeting_notes VALUES(?1,?2)",
        params![event, note],
    )?;
    Ok(())
}

fn validate(tx: &Transaction, d: &Value) -> Result<()> {
    valid_day(tx, d["rule"]["startDate"].as_str().ok_or(Error::Invalid)?)?;
    if d["rule"]["version"] != 1
        || !matches!(
            d["rule"]["unit"].as_str(),
            Some("DAY" | "WEEKDAY" | "WEEK" | "MONTH" | "YEAR")
        )
        || !matches!(d["rule"]["interval"].as_i64(), Some(1..=365))
        || !matches!(d["endDayOffset"].as_i64(), Some(0..=31))
        || !d["timeZone"].is_string()
        || !d["allDay"].is_boolean()
        || !d["title"].is_string()
        || d.to_string().len() > 131072
    {
        return Err(Error::Invalid);
    }
    for key in ["startTime", "endTime"] {
        let time = d[key].as_str().ok_or(Error::Invalid)?;
        if !exists(
            tx,
            "SELECT coalesce(length(?1)=5 AND strftime('%H:%M',?1)=?1,0)",
            [time],
        )? {
            return Err(Error::Invalid);
        }
    }
    Ok(())
}

pub(super) fn validate_zone(zone: &str) -> Result<()> {
    if zone.is_empty()
        || zone.len() > 100
        || zone.split('/').any(|part| {
            part.is_empty()
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'+' | b'-'))
        })
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn validate_write(tx: &Transaction, d: &Value) -> Result<()> {
    validate(tx, d)?;
    validate_zone(d["timeZone"].as_str().ok_or(Error::Invalid)?)?;
    let rule = &d["rule"];
    if rule.as_object().is_none_or(|obj| obj.len() != 4)
        || (rule["unit"] == "WEEKDAY" && rule["interval"] != 1)
        || ["startTime", "endTime"]
            .iter()
            .any(|key| d[*key].as_str().is_none_or(|t| t >= "24:00"))
        || (d["endDayOffset"] == 0
            && (d["allDay"] == true || d["endTime"].as_str() <= d["startTime"].as_str()))
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(super) fn create(
    tx: &Transaction,
    ws: &str,
    event: &str,
    series: &str,
    d: &Value,
) -> Result<()> {
    validate_write(tx, d)?;
    changed(tx.execute("INSERT INTO meeting_series(id,calendar_id,definition) SELECT ?1,calendar_id,?2 FROM active_events WHERE id=?3 AND calendar_id IN(SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?4)",params![series,d.to_string(),event,ws])?)?;
    tx.execute(
        "INSERT INTO meeting_slots(series_id,slot,event_id,exception) VALUES(?1,?2,?3,1)",
        params![series, d["rule"]["startDate"].as_str(), event],
    )?;
    Ok(())
}

pub(super) fn set_rule(tx: &Transaction, ws: &str, event: &str, d: Option<&Value>) -> Result<()> {
    let current:Option<(String,String)>=tx.query_row("SELECT s.series_id,s.slot FROM meeting_slots s JOIN active_events e ON s.event_id=e.id WHERE e.calendar_id IN(SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1) AND e.id=?2",params![ws,event],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let Some((series, slot)) = current else {
        if let Some(d) = d {
            return create(tx, ws, event, &Uuid::new_v4().to_string(), d);
        }
        return Ok(());
    };
    if let Some(d) = d {
        validate_write(tx, d)?;
        changed(tx.execute("UPDATE meeting_series SET definition=json_set(definition,'$.rule',json(?1)),revision=revision+1,until_date=NULL
            WHERE id=?2 AND json_extract(definition,'$.rule.startDate')=?3",
            params![d["rule"].to_string(),series,d["rule"]["startDate"].as_str()])?)?;
    } else {
        tx.execute(
            "UPDATE meeting_series SET until_date=?1,revision=revision+1 WHERE id=?2",
            params![slot, series],
        )?;
    }
    // The chosen instance survives even when it no longer matches the rule.
    changed(tx.execute(
        "UPDATE meeting_slots SET exception=1 WHERE event_id=?1",
        [event],
    )?)
}

pub(super) fn delete_series(tx: &Transaction, ws: &str, event: &str) -> Result<()> {
    let series:String=tx.query_row("SELECT series_id FROM meeting_slots s JOIN active_events e ON e.id=s.event_id WHERE e.calendar_id IN(SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1) AND e.id=?2",params![ws,event],|r|r.get(0))?;
    tx.execute("DELETE FROM events WHERE id IN(SELECT event_id FROM meeting_slots WHERE series_id=?1) AND calendar_id IN(SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?2)",params![series,ws])?;
    changed(tx.execute("DELETE FROM meeting_series WHERE id=?1", [series])?)
}

pub(crate) fn materialize(tx: &Transaction, ws: &str, rows: Vec<Occurrence>) -> Result<()> {
    if rows.len() > 5000 {
        return Err(Error::TooLarge);
    }
    for row in rows {
        valid_day(tx, &row.slot)?;
        if exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM meeting_slots WHERE series_id=?1 AND slot=?2)",
            params![row.series_id, row.slot],
        )? {
            continue;
        }
        if !exists(
            tx,
            "SELECT coalesce(julianday(?2)>julianday(?1),0)",
            params![row.start, row.end],
        )? {
            return Err(Error::Invalid);
        }
        let id = Uuid::new_v4().to_string();
        changed(tx.execute("INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description,details,time_zone)
 SELECT ?1,c.workspace_id,c.id,json_extract(definition,'$.title'),?3,?4,json_extract(definition,'$.allDay'),
 coalesce(json_extract(definition,'$.details.location'),''),coalesce(json_extract(definition,'$.details.description'),''),
 coalesce(json_extract(definition,'$.details'),'{}'),json_extract(definition,'$.timeZone')
 FROM meeting_series r JOIN calendars c ON r.calendar_id=c.id WHERE r.id=?5 AND c.id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?2) AND r.revision=?6 AND (r.until_date IS NULL OR r.until_date>=?7)",params![id,ws,row.start,row.end,row.series_id,row.revision,row.slot])?)?;
        tx.execute(
            "INSERT INTO meeting_slots(series_id,slot,event_id) VALUES(?1,?2,?3)",
            params![row.series_id, row.slot, id],
        )?;
    }
    Ok(())
}

pub(super) fn calendar_anchor(tx: &Transaction, ws: &str, id: &str) -> Result<String> {
    Ok(tx.query_row("SELECT c.workspace_id FROM calendars c JOIN calendar_spaces s ON s.calendar_id=c.id WHERE c.id=?1 AND s.workspace_id=?2",params![id,ws],|r|r.get(0))?)
}

pub(super) fn set_spaces(
    tx: &Transaction,
    id: &str,
    owner: &str,
    spaces: Vec<String>,
) -> Result<()> {
    let Some(first) = spaces.first() else {
        return Err(Error::Invalid);
    };
    let mut seen = std::collections::HashSet::new();
    for space in &spaces {
        super::valid_id(space)?;
        if !seen.insert(space)
            || !exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?1)",
                [space],
            )?
        {
            return Err(Error::Invalid);
        }
    }
    tx.execute("DELETE FROM calendar_links WHERE calendar_id=?1", [id])?;
    // Keep the existing composite FK anchor whenever possible. A calendar
    // can move to another workspace without replacing any event or series.
    let anchor = if spaces.iter().any(|s| s == owner) {
        owner
    } else {
        first
    };
    if anchor != owner {
        tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
        changed(tx.execute(
            "UPDATE calendars SET workspace_id=?2 WHERE id=?1",
            params![id, anchor],
        )?)?;
        tx.execute(
            "UPDATE events SET workspace_id=?2 WHERE calendar_id=?1",
            params![id, anchor],
        )?;
    }
    for space in &spaces {
        if space != anchor {
            tx.execute(
                "INSERT INTO calendar_links(calendar_id,workspace_id) VALUES(?1,?2)",
                params![id, space],
            )?;
        }
    }
    Ok(())
}

pub(crate) fn schedule(
    db: &rusqlite::Connection,
    workspace: &str,
) -> Result<(Vec<Value>, Vec<Value>)> {
    let p = [workspace];
    let series=super::array(db,"SELECT json_object('id',id,'calendarId',calendar_id,'revision',revision,'untilDate',until_date,'definition',json(definition))
          FROM meeting_series WHERE calendar_id IN (SELECT calendar_id FROM calendar_spaces WHERE workspace_id=?1)",p)?;
    let slots=super::array(db,"SELECT json_object('seriesId',s.series_id,'slot',s.slot,'eventId',s.event_id)
          FROM meeting_slots s JOIN meeting_series r ON r.id=s.series_id JOIN calendar_spaces c ON c.calendar_id=r.calendar_id WHERE c.workspace_id=?1",p)?;

    Ok((series, slots))
}
