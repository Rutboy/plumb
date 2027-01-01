//! The only script is the locally compiled KakDela parser. No module loader,
//! network, timers or filesystem bindings. Never propagate JS exception text.
use crate::model::{Error, Result};
use jiff::{civil::DateTime, tz::TimeZone};
use rquickjs::{Context, Function, Runtime};
use serde_json::Value;
use std::time::{Duration, Instant};

pub(super) fn resolve(zone: &str, wall: &str) -> Option<jiff::Timestamp> {
    let dt: DateTime = wall.parse().ok()?;
    TimeZone::get(zone).ok()?.to_timestamp(dt).ok()
}

pub(crate) struct Engine(Context);
impl Engine {
    pub fn new() -> Result<Self> {
        let rt = Runtime::new().map_err(|_| Error::Invalid)?;
        rt.set_memory_limit(384 * 1024 * 1024);
        rt.set_max_stack_size(512 * 1024);
        let deadline = Instant::now() + Duration::from_secs(20);
        rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
        let ctx = Context::full(&rt).map_err(|_| Error::Invalid)?;
        ctx.with(|ctx| -> rquickjs::Result<()> {
            let globals = ctx.globals();
            globals.set(
                "nativeBytes",
                Function::new(ctx.clone(), |s: String| s.len())?,
            )?;
            globals.set(
                "nativeCallUrl",
                Function::new(ctx.clone(), |s: String| {
                    reqwest::Url::parse(&s).is_ok_and(|url| {
                        url.scheme() == "https"
                            && url.username().is_empty()
                            && url.password().is_none()
                    })
                })?,
            )?;
            globals.set(
                "nativeOffsetAt",
                Function::new(ctx.clone(), |zone: String, at: f64| {
                    jiff::Timestamp::from_millisecond(at as i64)
                        .and_then(|ts| ts.in_tz(&zone))
                        .map_or(f64::NAN, |z| z.offset().seconds() as f64)
                })?,
            )?;
            globals.set(
                "nativeDigest",
                Function::new(ctx.clone(), |s: String| crate::ai::jobs::digest(s))?,
            )?;
            globals.set(
                "nativeOffset",
                Function::new(ctx.clone(), |zone: String, wall: String, strict: bool| {
                    let instant = if strict {
                        wall.parse::<DateTime>().ok().and_then(|dt| {
                            TimeZone::get(&zone)
                                .ok()?
                                .to_ambiguous_timestamp(dt)
                                .unambiguous()
                                .ok()
                        })
                    } else {
                        resolve(&zone, &wall)
                    };
                    instant.map_or(f64::NAN, |ts| ts.as_millisecond() as f64)
                })?,
            )?;
            globals.set(
                "nativeMidnight",
                Function::new(ctx.clone(), |zone: String, day: String| {
                    resolve(&zone, &format!("{day}T00:00:00"))
                        .map_or(f64::NAN, |ts| ts.as_millisecond() as f64)
                })?,
            )?;
            ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/calendar.js")))
        })
        .map_err(|_| Error::Invalid)?;
        Ok(Self(ctx))
    }
    pub fn prepare(&self, body: &str, zone: &str) -> Result<Value> {
        self.parse(body, zone, false)
    }
    pub fn calendar_timezone(&self, raw: &str) -> Option<Value> {
        if raw.len() > 65_536 {
            return None;
        }
        let parsed = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.calendarTimezone")?
                    .call((raw,))
            })
            .ok()?;
        serde_json::from_str(&parsed).ok()
    }
    pub fn write(&self, input: &Value, project: bool) -> Result<Value> {
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>(if project {
                    "CalendarEngine.projectWrite"
                } else {
                    "CalendarEngine.prepareWrite"
                })?
                .call((input.to_string(),))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        serde_json::from_str(&raw).map_err(|_| Error::Invalid)
    }
    pub fn report(
        &self,
        body: &str,
        from: &str,
        to: &str,
        login: &str,
    ) -> Result<(String, Vec<Value>)> {
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.report")?
                    .call((body, from, to, login))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        let (uid, mut rows, mut flags): (String, Vec<Value>, Value) =
            serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
        if flags.is_object() {
            let proof = flags.as_object_mut().and_then(|f| f.remove("proof"));
            if let (Some(row), Some(proof)) = (rows.first_mut(), proof) {
                row["davProof"] = proof;
            }
            for row in &mut rows {
                row["sourceTime"]["dav"] = flags.clone();
            }
        }
        Ok((uid, rows))
    }
    pub fn dav_resource_uid(&self, body: &str) -> Result<String> {
        if body.len() > 100_000 {
            return Err(Error::TooLarge);
        }
        self.0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.davResourceUid")?
                    .call((body,))
            })
            .map_err(|_| Error::Invalid)
    }
    pub fn reconcile(&self, doc: &str, slots: &str) -> Result<Vec<(String, Vec<Value>)>> {
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.reconcile")?
                    .call((doc, slots))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        serde_json::from_str(&raw).map_err(|_| Error::Invalid)
    }
    pub fn parse(&self, body: &str, zone: &str, strict: bool) -> Result<Value> {
        // Check UTF-8 bytes before copying the file into QuickJS. Passing
        // the whole string back to Rust just to count it doubles peak input.
        if body.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.prepare")?
                    .call((body, zone, strict))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 80 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        serde_json::from_str(&raw).map_err(|_| Error::Invalid)
    }
    pub fn replacement(&self, item: &str, zones: &str) -> Result<(Vec<Value>, Vec<String>)> {
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.replacement")?
                    .call((item, zones))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        serde_json::from_str(&raw).map_err(|_| Error::Invalid)
    }
    pub fn expand(
        &self,
        item: &str,
        zones: &str,
        from: &str,
        to: &str,
        zone: &str,
    ) -> Result<Vec<Value>> {
        let raw = self
            .0
            .with(|ctx| -> rquickjs::Result<String> {
                ctx.eval::<Function, _>("CalendarEngine.expand")?
                    .call((item, zones, from, to, zone))
            })
            .map_err(|_| Error::Invalid)?;
        if raw.len() > 32 * 1024 * 1024 {
            return Err(Error::TooLarge);
        }
        serde_json::from_str(&raw).map_err(|_| Error::Invalid)
    }
}

#[test]
fn native_ical_engine() {
    let engine = Engine::new().unwrap();
    let doc=engine.prepare("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:daily\r\nDTSTART;TZID=Europe/Berlin:20260328T090000\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR","UTC").unwrap();
    let rows = engine
        .expand(
            &doc["items"][0].to_string(),
            "[]",
            "2030-07-01",
            "2030-07-02",
            "UTC",
        )
        .unwrap();
    assert_eq!(rows[0]["start"], "2030-07-01T07:00:00.000Z");
}
