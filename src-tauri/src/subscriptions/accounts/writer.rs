//! Retries require explicit intent, identical bytes and a fresh negative check. Scheduled verification never gets a request body.
use super::*;
use crate::subscriptions::transport::{self, ObjectRequest, Read, Response};
use db::writes::{self, Admission, Intent, Job};

pub(super) async fn submit(state: &AppState, ws: &str, a: &Intent) -> Result<Value> {
    let admission = writes::prepare(&mut state.store()?.db, ws, a);
    match admission {
        Ok(Admission::Prior(result)) => Ok(result),
        Ok(Admission::Run(job)) => run(state, *job, Some(a)).await,
        Err(Error::Conflict) => Ok(json!({"problem":"conflict"})),
        Err(e) => Err(e),
    }
}
pub(super) async fn run(state: &AppState, mut job: Job, input: Option<&Intent>) -> Result<Value> {
    let mut rejected = false;
    let result = tokio::time::timeout(
        Duration::from_secs(60),
        transport::WRITE_BUDGET.scope((), execute(state, &mut job, input, &mut rejected)),
    )
    .await
    .unwrap_or(Err(("timeout", 0)));
    if let Err((code, delay)) = result {
        writes::failure(
            &mut state.store()?.db,
            &job,
            code,
            delay,
            rejected && job.attempts == 0,
        )?;
    }
    let result = writes::status(&state.store()?.db, &job.workspace, &job.id)?;
    if job.removing {
        let _ = cleanup(state);
    }
    Ok(result)
}

pub(super) fn cleanup(state: &AppState) -> Result<()> {
    let proofs = writes::expired_locators(&state.store()?.db)?;
    if proofs.is_empty() {
        return Ok(());
    }
    let vault = delete_vault(state)?;
    for proof in proofs {
        if valid_id(&proof).is_ok() && vault.set(&proof, None).is_ok() {
            state.store()?.db.execute(
                "UPDATE dav_writes SET locator_saved=0 WHERE proof=?",
                [proof],
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
tokio::task_local! {
    pub(super) static TEST_LOCATORS: crate::ai::CredentialFixture;
}

fn delete_vault(state: &AppState) -> Result<Vault> {
    let vault = Vault::scoped(&state.store()?.root, "CalDAVDelete");
    #[cfg(test)]
    let vault = {
        let mut vault = vault;
        vault.fixture = TEST_LOCATORS.try_with(Clone::clone).ok();
        vault
    };
    Ok(vault)
}

async fn object(
    session: &dav::Session<'_>,
    target: &dav::Object,
    request: ObjectRequest<'_>,
) -> Outcome<Response> {
    let result = transport::send(
        target.url(),
        Read::Object(session.auth, target, request),
        session.current,
    )
    .await;
    if matches!(result, Err(("unauthorized", _))) && session.revoked().await {
        return Err(("revoked", 0));
    }
    result
}

#[derive(Clone, Copy)]
enum Evidence<'a> {
    Read,
    Operation,
    YandexCreate(&'a str),
}

fn projection(j: &Job, secret: &Secret, body: &str, evidence: Evidence<'_>) -> Outcome<Vec<Value>> {
    if body.len() > 100_000 {
        return Err(("limit", 0));
    }
    let proof = !matches!(evidence, Evidence::Read);
    let mut slots = j.slots.clone();
    let remap = if proof { j.remap.as_slice() } else { &[] };
    for (old, new) in remap {
        if old == new {
            continue;
        }
        if slots.contains(new) || j.retired.contains(new) {
            return Err(("conflict", 0));
        }
        let slot = slots.iter_mut().find(|s| *s == old).ok_or(INVALID)?;
        *slot = new.clone();
    }
    if proof && valid_id(&j.proof).is_err() {
        return Err(INVALID);
    }
    let yandex_create = match evidence {
        Evidence::YandexCreate(sent) => Some(sent),
        _ => None,
    };
    let input = json!({"body":body,"uid":j.uid,"login":secret.login,"date":j.day,"slots":slots,
        "proof":proof.then_some(&j.proof),"yandexCreate":yandex_create});
    let mut out = Engine::new()
        .and_then(|e| e.write(&input, true))
        .map_err(|_| ("unsupported", 0))?;
    let mut flags = out["flags"].take();
    if let Some(fields) = flags.as_object_mut() {
        fields.remove("proof");
    }
    let mut rows: Vec<Value> = serde_json::from_value(out["rows"].take()).map_err(|_| INVALID)?;
    if !flags.is_object() || (j.identity.is_none() && rows.is_empty()) {
        return Err(INVALID);
    }
    for row in &mut rows {
        if secret.reflected_value(row) {
            return Err(INVALID);
        }
        row["sourceTime"]["dav"] = flags.clone();
    }
    for (_, new) in remap {
        if !rows.iter().any(|r| r["sourceInstanceId"] == *new) {
            return Err(INVALID);
        }
    }
    Ok(rows)
}

fn publish(
    state: &AppState,
    j: &Job,
    secret: &Secret,
    response: Response,
    evidence: Evidence<'_>,
) -> Outcome<()> {
    let body = response.body.ok_or(INVALID)?;
    if response
        .etag
        .as_ref()
        .is_some_and(|tag| secret.reflected(tag))
    {
        return Err(INVALID);
    }
    let rows = projection(j, secret, &body, evidence)?;
    let item = db::Item {
        rows,
        uid: j.uid.clone(),
        hash: digest(body),
        href: j.href.clone().ok_or(INVALID)?,
        etag: response.etag,
    };
    let db = &mut state.store().map_err(|_| LOCAL)?.db;
    match evidence {
        Evidence::YandexCreate(_) => writes::finish_yandex_creation(db, j, item),
        _ => writes::finish(db, j, Some(item)),
    }
    .map_err(|_| LOCAL)
}

fn confirmation_read(j: &Job) -> ObjectRequest<'static> {
    if j.identity.is_none() {
        ObjectRequest::ReadCreated
    } else {
        ObjectRequest::Get
    }
}

fn matches_dispatch(j: &Job, body: &str) -> bool {
    let Some(expected) = j.dispatch.as_deref() else {
        return false;
    };
    if digest(body) == expected {
        return true;
    }
    // The serializer ends each content line with CRLF. Normalize line endings only.
    let mut normalized = String::with_capacity(body.len());
    for line in body.lines() {
        normalized.push_str(line);
        normalized.push_str("\r\n");
    }
    digest(normalized) == expected
}

async fn confirm_write(
    state: &AppState,
    j: &Job,
    secret: &Secret,
    session: &dav::Session<'_>,
    cal: &dav::Collection,
    response: Response,
    acknowledged_yandex_body: Option<&str>,
) -> Outcome<()> {
    let mut evidence = Evidence::Operation;
    if response.etag.is_none() {
        let body = response.body.as_deref().ok_or(INVALID)?;
        // The operation marker proves origin, but may survive someone else's edit.
        // Read-only confirmation requires the dispatched bytes and a unique UID match.
        if j.identity.is_some() {
            return Err(("validator", 0));
        }
        let href = j.href.as_deref().ok_or(INVALID)?;
        let numeric_tag = if matches_dispatch(j, body) {
            None
        } else {
            let sent = acknowledged_yandex_body.ok_or(("validator", 0))?;
            let tag = response
                .object
                .as_ref()
                .and_then(|object| object.numeric_tag.as_deref())
                .ok_or(("validator", 0))?;
            evidence = Evidence::YandexCreate(sent);
            Some(tag)
        };
        session
            .confirm_created(cal, &j.uid, href, body, numeric_tag)
            .await?;
    }
    publish(state, j, secret, response, evidence)
}

async fn execute(
    state: &AppState,
    j: &mut Job,
    intent: Option<&Intent>,
    rejected: &mut bool,
) -> Outcome<()> {
    let secret = credentials(state, &j.provider, &j.handle)?;
    let base = secret.url()?;
    let auth = secret.auth();
    let current = || {
        state
            .store()
            .is_ok_and(|s| writes::current(&s.db, j).unwrap_or(false))
    };
    let session = dav::Session {
        base: &base,
        auth: &auth,
        login: &secret.login,
        current: &current,
    };
    let discovery = session.discover(Some(&j.source)).await?;
    if discovery.source != j.source {
        return Err(("identity", 0));
    }
    for url in &discovery.probes {
        if dav::identity(url)? == j.collection && session.confirm_denial(url).await? {
            return Err(("denied", 0));
        }
    }
    let cal = discovery
        .calendars
        .iter()
        .find(|c| c.id == j.collection)
        .ok_or(
            if discovery.complete || discovery.denied.as_ref() == Some(&j.collection) {
                ("denied", 0)
            } else {
                ("missing", 0)
            },
        )?;
    if intent.is_some()
        && writes::narrow(&state.store().map_err(|_| LOCAL)?.db, j, &cal.capabilities)
            .map_err(|_| STALE)?
    {
        return Err(("access", 0));
    }
    let target = if j.identity.is_none() {
        dav::Object::new(cal, j.uid.parse().map_err(|_| INVALID)?)?
    } else {
        let hash = j.href.as_deref().ok_or(INVALID)?;
        match session.locate(cal, &j.uid, hash).await? {
            Some(object) => object,
            // Absence from a UID search after restart is insufficient.
            // A portable backup does not carry the original private locator.
            None if j.removing
                && !j.restored
                && j.binding.as_deref() == Some(&writes::binding(j)) =>
            {
                let saved = delete_vault(state)
                    .map_err(|_| LOCAL)?
                    .read(&j.proof)
                    .map_err(|_| LOCAL)?
                    .ok_or(LOCAL)?;
                let target = dav::Object::child(cal, &saved)?;
                if dav::identity(target.url())? != hash
                    || !matches!(
                        object(&session, &target, ObjectRequest::Get).await,
                        Err(("missing", _))
                    )
                {
                    return Err(("unknown", 0));
                }
                return writes::finish(&mut state.store().map_err(|_| LOCAL)?.db, j, None)
                    .map_err(|_| LOCAL);
            }
            None => return Err(("missing", 0)),
        }
    };
    let hash = dav::identity(target.url())?;
    if j.href.as_ref().is_some_and(|expected| *expected != hash) {
        return Err(("conflict", 0));
    }
    let mut previous = None;
    if j.attempts > 0 {
        let result = object(&session, &target, confirmation_read(j)).await;
        match result {
            Err(("missing", _))
                if j.identity.is_none() && session.locate(cal, &j.uid, &hash).await?.is_none() => {}
            Ok(response) if j.identity.is_some() && response.etag == j.tag => {
                previous = Some(response)
            }
            Ok(response) if !j.removing => {
                return confirm_write(state, j, &secret, &session, cal, response, None).await
            }
            Err(error) => return Err(error),
            _ => return Err(("unknown", 0)),
        }
        if j.restored || j.attempts >= 3 || j.binding.as_deref() != Some(&writes::binding(j)) {
            return Err(("unknown", 0));
        }
        if intent.is_none() {
            return Err(("retryable", 0));
        }
    }
    let a = intent.ok_or(INVALID)?;

    let original = if j.identity.is_some() {
        let response = if let Some(response) = previous {
            response
        } else {
            object(&session, &target, ObjectRequest::Get).await?
        };
        if a.refresh {
            return publish(state, j, &secret, response, Evidence::Read);
        }
        if response.etag != a.expected_etag {
            return Err(("conflict", 0));
        }
        let body = response.body.ok_or(INVALID)?;
        let rows = projection(j, &secret, &body, Evidence::Read)?;
        if !rows
            .iter()
            .any(|r| r["sourceInstanceId"].as_str() == j.identity.as_deref())
        {
            return Err(("conflict", 0));
        }
        Some(body)
    } else {
        None
    };
    let timezone = cal
        .timezone
        .as_deref()
        .and_then(|s| Engine::new().ok()?.calendar_timezone(s));
    let at = j
        .sent_at
        .unwrap_or_else(|| jiff::Timestamp::now().as_second());
    let input = json!({"input":a.input,"body":original,"slots":j.slots,"timezone":timezone.as_ref().map(|z|&z["definition"]),
        "target":{"stamp":at*1000,"uid":j.uid,"identity":j.identity,"scope":a.scope,"proof":j.proof}});
    let mut prepared = Engine::new()
        .and_then(|e| e.write(&input, false))
        .map_err(|_| ("unsupported", 0))?;
    if prepared["problem"] == "guests" {
        return Err(("guests", 0));
    }
    let removing = prepared["delete"] == true;
    let right = if removing {
        "delete"
    } else if original.is_some() {
        "update"
    } else {
        "create"
    };
    if [&j.rights, &cal.capabilities]
        .iter()
        .any(|v| v["known"] != true || v["vevent"] != true || v[right] != true)
    {
        return Err(("access", 0));
    }
    if original.is_some() {
        session.privilege(&target, removing).await?;
    }
    j.href = Some(hash);
    j.removing = removing;
    if prepared["remap"].is_array() {
        j.remap = serde_json::from_value(prepared["remap"].take()).map_err(|_| INVALID)?;
    }
    j.sent_at = Some(at);
    j.dispatch = Some(digest(prepared["body"].as_str().unwrap_or("DELETE")));
    let request = if removing {
        ObjectRequest::Delete(j.tag.as_deref().ok_or(INVALID)?)
    } else {
        let body = prepared["body"].as_str().ok_or(INVALID)?;
        projection(j, &secret, body, Evidence::Operation)?;
        match j.tag.as_deref() {
            Some(tag) => ObjectRequest::Update(tag, body.into()),
            None if original.is_none() => ObjectRequest::Create(body.into()),
            None => return Err(INVALID),
        }
    };
    let current = || {
        state
            .store()
            .is_ok_and(|s| writes::current(&s.db, j).unwrap_or(false))
    };
    let session = dav::Session {
        base: &base,
        auth: &auth,
        login: &secret.login,
        current: &current,
    };
    if removing {
        let vault = delete_vault(state).map_err(|_| LOCAL)?;
        let url = target.url().as_str();
        if url.len() > 2048 {
            return Err(("limit", 0));
        }
        writes::reserve_locator(&state.store().map_err(|_| LOCAL)?.db, j).map_err(|_| LOCAL)?;
        vault.set(&j.proof, Some(url)).map_err(|_| ("vault", 0))?;
    }
    writes::sent(&mut state.store().map_err(|_| LOCAL)?.db, j).map_err(|_| STALE)?;
    let result = object(&session, &target, request).await;
    let acknowledged_yandex_body = (!removing
        && j.identity.is_none()
        && j.attempts == 0
        && !j.restored
        && !a.retry
        && j.provider == "YANDEX"
        && session.base.as_str() == YANDEX
        && result.as_ref().is_ok_and(|response| {
            response
                .object
                .as_ref()
                .is_some_and(|object| object.created)
        }))
    .then(|| prepared["body"].as_str())
    .flatten();
    if let Err(e @ ("unauthorized" | "revoked" | "access" | "missing" | "locked" | "conflict", _)) =
        result
    {
        *rejected = true;
        if e.0 == "conflict" && j.attempts > 0 && !removing {
            return publish(
                state,
                j,
                &secret,
                object(&session, &target, ObjectRequest::Get).await?,
                Evidence::Operation,
            );
        }
        return Err(e);
    }
    if matches!(result, Err(("retry", _))) {
        return result.map(|_| ());
    }
    // Lost acknowledgements and server errors take the same proof path.
    let response = object(&session, &target, confirmation_read(j)).await;
    if let Err(e @ ("revoked" | "retry", _)) = response {
        return Err(e);
    }
    if removing {
        if !matches!(response, Err(("missing", _)))
            || session
                .locate(cal, &j.uid, j.href.as_deref().ok_or(INVALID)?)
                .await?
                .is_some()
        {
            return Err(("unknown", 0));
        }
        writes::finish(&mut state.store().map_err(|_| LOCAL)?.db, j, None).map_err(|_| LOCAL)
    } else {
        confirm_write(
            state,
            j,
            &secret,
            &session,
            cal,
            response?,
            acknowledged_yandex_body,
        )
        .await
    }
}
