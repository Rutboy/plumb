//! One short-lived, verified TLS connection per calendar request. Do not retain reqwest errors (they contain URLs).
use hyper::{body::Bytes, client::conn::http1, Request};
#[cfg(test)]
use reqwest::Client;
use reqwest::{header::HeaderMap, Url};
use tokio_native_tls::{native_tls, TlsConnector};
#[cfg(test)]
tokio::task_local! { pub(super) static TEST_ROOT: native_tls::Certificate; }
#[cfg(test)]
tokio::task_local! { pub(super) static TEST_YANDEX_PORT: u16; }
tokio::task_local! {pub(super) static WRITE_BUDGET: ();}
pub(super) const STALE: Failure = ("stale", 0);
pub(crate) fn strong(tag: &str) -> bool {
    let b = tag.as_bytes();
    (2..=1024).contains(&b.len())
        && b[0] == b'"'
        && b[b.len() - 1] == b'"'
        && b[1..b.len() - 1].iter().all(|v| matches!(v, 33 | 35..=126))
}
pub(super) enum ObjectRequest<'a> {
    Get,
    ReadCreated,
    Create(String),
    Update(&'a str, String),
    Delete(&'a str),
}
pub(super) enum Read<'a> {
    Object(&'a str, &'a super::dav::Object, ObjectRequest<'a>),
    Feed(Option<&'a str>, Option<&'a str>),
    Properties(&'a str, bool, String),
    Report(&'a str, String),
}
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};

pub(super) const LIMIT: usize = 5_000_000;
pub(super) type Failure = (&'static str, i64);
pub(super) const NETWORK: Failure = ("network", 0);
pub(super) const INVALID: Failure = ("format", 0);
pub(super) struct Response {
    pub body: Option<String>,
    pub etag: Option<String>,
    pub modified: Option<String>,
    pub object: Option<ObjectEvidence>,
}
pub(super) struct ObjectEvidence {
    pub created: bool,
    pub numeric_tag: Option<String>,
}
// Same public unicast policy as KakDela lib/calendar/caldav/server-url.ts.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 168, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 31, 196, _]
                | [192, 52, 193, _]
                | [192, 175, 48, _]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
                | [168, 63, 129, 16]
        ),
        IpAddr::V6(ip) => {
            let s = ip.segments();
            (0x2000..=0x3fff).contains(&s[0])
                && !matches!(
                    s,
                    [0x2001, 0..=0x1ff | 0xdb8, ..]
                        | [0x2002, ..]
                        | [0x2620, 0x4f, 0x8000, ..]
                        | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}
pub(super) fn normalize(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    let (scheme, rest) = raw.split_once("://")?;
    if raw.len() > 4096
        || !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("webcal"))
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '#' | '\\'))
        || rest.starts_with('/')
        || rest.split(['?', '/']).next()?.contains('@')
    {
        return None;
    }
    let url = Url::parse(&format!("https://{rest}")).ok()?;
    if url.as_str().len() > 4096
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let host = url.host_str()?.trim_matches(['[', ']']);
    if let Ok(ip) = host.parse() {
        if !public(ip) {
            return None;
        }
    } else {
        let name = host.strip_suffix('.').unwrap_or(host);
        if !name.contains('.')
            || name.split('.').any(str::is_empty)
            || matches!(
                name.rsplit('.').next()?,
                "localhost" | "local" | "internal" | "lan" | "home" | "arpa"
            )
        {
            return None;
        }
    }
    Some(url)
}
fn retry(value: &str, now: i64) -> i64 {
    value
        .parse::<i64>()
        .ok()
        .or_else(|| {
            let date = value.strip_suffix(" GMT")?;
            let t = jiff::Timestamp::strptime("%a, %d %b %Y %H:%M:%S %z", format!("{date} +0000"))
                .ok()?;
            Some(t.as_second() - now)
        })
        .unwrap_or(0)
        .clamp(0, 86400)
}
fn pinned(addrs: &[SocketAddr]) -> bool {
    !addrs.is_empty() && addrs.iter().all(|a| public(a.ip()))
}

pub(super) async fn get(
    url: Url,
    etag: Option<&str>,
    modified: Option<&str>,
    current: impl Fn() -> bool,
) -> Result<Response, Failure> {
    send(&url, Read::Feed(etag, modified), current).await
}

pub(super) async fn send(
    url: &Url,
    read: Read<'_>,
    current: impl Fn() -> bool,
) -> Result<Response, Failure> {
    deadline(Duration::from_secs(10), async {
        let host = url.host_str().ok_or(NETWORK)?.trim_matches(['[', ']']);
        let port = url.port_or_known_default().ok_or(NETWORK)?;
        if url.scheme() != "https" || !current() {
            return Err(STALE);
        }
        // In the isolated Yandex drill use the same test-only TLS route as
        // other wire fixtures, while retaining the provider origin and paths.
        #[cfg(test)]
        let (host, port) = match TEST_YANDEX_PORT.try_with(|p| *p) {
            Ok(p) if host == "caldav.yandex.ru" && TEST_ROOT.try_with(|_| ()).is_ok() => {
                ("fixture.example.test", p)
            }
            Ok(_) => return Err(INVALID),
            Err(_) => (host, port),
        };
        let tls = native_tls::TlsConnector::builder();
        let lookup = host;
        #[cfg(test)]
        let (lookup, tls) = if host == "fixture.example.test" && TEST_ROOT.try_with(|_| ()).is_ok()
        {
            let mut tls = tls;
            TEST_ROOT.with(|root| {
                tls.add_root_certificate(root.clone());
            });
            ("localhost", tls)
        } else {
            (lookup, tls)
        };
        let addresses: Vec<_> = tokio::net::lookup_host((lookup, port))
            .await
            .map_err(|_| NETWORK)?
            .collect();
        let permitted = pinned(&addresses);
        #[cfg(test)]
        let permitted =
            permitted || (lookup != host && addresses.iter().all(|a| a.ip().is_loopback()));
        if !permitted || addresses.len() > 64 {
            return Err(NETWORK);
        }
        // The temporary TLS listener binds IPv4 only. Keep the system DNS
        // lookup and the complete address check above even in the fixture.
        #[cfg(test)]
        let addresses: Vec<_> = addresses
            .into_iter()
            .filter(|a| lookup == host || a.is_ipv4())
            .collect();
        let stream = tokio::net::TcpStream::connect(&addresses[..])
            .await
            .map_err(|_| NETWORK)?;
        let peer = stream.peer_addr().map_err(|_| NETWORK)?;
        if !addresses
            .iter()
            .any(|a| a.ip() == peer.ip().to_canonical() && a.port() == peer.port())
        {
            return Err(NETWORK);
        }
        let connector = TlsConnector::from(tls.build().map_err(|_| NETWORK)?);
        let stream = connector.connect(host, stream).await.map_err(|_| NETWORK)?;
        let (mut client, connection) = http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|_| NETWORK)?;
        // Dropping the request (including deadline expiry) closes this exact socket.
        struct Driver(tokio::task::JoinHandle<()>);
        impl Drop for Driver {
            fn drop(&mut self) {
                self.0.abort()
            }
        }
        let _driver = Driver(tokio::spawn(async move {
            let _ = connection.await;
        }));
        let (authority, path) = url.as_str()[8..].split_once('/').ok_or(INVALID)?;
        let mut builder = Request::builder()
            .uri(format!("/{path}"))
            .header("host", authority)
            .header("accept-encoding", "identity")
            .header("cache-control", "no-store")
            .header("connection", "close");
        let conditional = matches!(read, Read::Feed(Some(_), _) | Read::Feed(_, Some(_)));
        let dav = !matches!(read, Read::Feed(..));
        let report = matches!(read, Read::Report(..));
        let depth_one = report || matches!(read, Read::Properties(_, true, _));
        let object = matches!(read, Read::Object(..));
        let strict_get = matches!(read, Read::Object(_, _, ObjectRequest::Get));
        let read_created = matches!(read, Read::Object(_, _, ObjectRequest::ReadCreated));
        let body = match read {
            Read::Object(auth, target, op) => {
                if target.url() != url {
                    return Err(INVALID);
                }
                let mut value =
                    reqwest::header::HeaderValue::from_str(auth).map_err(|_| INVALID)?;
                value.set_sensitive(true);
                builder = builder.header("authorization", value);
                let body = match op {
                    ObjectRequest::Get | ObjectRequest::ReadCreated => String::new(),
                    ObjectRequest::Create(body) => {
                        builder = builder.method("PUT").header("if-none-match", "*");
                        body
                    }
                    ObjectRequest::Update(tag, body) if strong(tag) => {
                        builder = builder.method("PUT").header("if-match", tag);
                        body
                    }
                    ObjectRequest::Delete(tag) if strong(tag) => {
                        builder = builder.method("DELETE").header("if-match", tag);
                        String::new()
                    }
                    _ => return Err(INVALID),
                };
                if body.len() > 100_000 {
                    return Err(INVALID);
                }
                if !body.is_empty() {
                    builder = builder.header("content-type", "text/calendar; charset=utf-8");
                }
                body
            }
            Read::Feed(tag, date) => {
                if let Some(tag) = tag {
                    builder = builder.header("if-none-match", tag)
                }
                if let Some(date) = date {
                    builder = builder.header("if-modified-since", date)
                }
                String::new()
            }
            Read::Properties(auth, _, body) | Read::Report(auth, body) => {
                let mut value =
                    reqwest::header::HeaderValue::from_str(auth).map_err(|_| INVALID)?;
                value.set_sensitive(true);
                builder = builder
                    .method(if report { "REPORT" } else { "PROPFIND" })
                    .header("depth", if depth_one { "1" } else { "0" })
                    .header("content-type", "application/xml; charset=utf-8")
                    .header("authorization", value);
                body
            }
        };
        let request = builder
            .body(http_body_util::Full::new(Bytes::from(body)))
            .map_err(|_| INVALID)?;
        if !current() {
            return Err(STALE);
        }
        let response = client
            .send_request(request)
            .await
            .map_err(|_| NETWORK)?
            .map(reqwest::Body::wrap)
            .into();
        if object {
            receive_object(response, strict_get, read_created).await
        } else if dav {
            receive_dav(response).await
        } else {
            receive(response, url, conditional).await
        }
    })
    .await
}
async fn receive_object(
    mut res: reqwest::Response,
    strict_get: bool,
    read_created: bool,
) -> Result<Response, Failure> {
    let get = strict_get || read_created;
    let h = res.headers();
    if h.contains_key("content-range")
        || h.get_all("content-encoding")
            .iter()
            .any(|v| v != "identity")
    {
        return Err(INVALID);
    }
    let status = res.status().as_u16();
    match status {
        200 => (),
        201 | 204 if !get => (),
        401 => return Err(("unauthorized", 0)),
        403 => return Err(("access", 0)),
        404 | 410 => return Err(("missing", 0)),
        409 | 412 => return Err(("conflict", 0)),
        423 => return Err(("locked", 0)),
        429 | 503 => {
            return Err((
                "retry",
                retry(
                    &header(h, "retry-after").unwrap_or_default(),
                    jiff::Timestamp::now().as_second(),
                ),
            ))
        }
        _ => return Err(NETWORK),
    }
    let raw_tag = if get {
        let count = h.get_all("etag").iter().count();
        if count > 1 {
            return Err(("validator", 0));
        }
        header(h, "etag")
    } else {
        None
    };
    let etag = raw_tag.as_ref().filter(|s| strong(s)).cloned();
    if strict_get && etag.is_none() {
        return Err(("validator", 0));
    }
    let numeric_tag = raw_tag
        .filter(|s| read_created && s.len() == 13 && s.as_bytes().iter().all(u8::is_ascii_digit));
    let body = bounded_body(&mut res, if get { 100_000 } else { 130_000 }).await?;
    Ok(Response {
        etag,
        body: Some(body),
        modified: None,
        object: Some(ObjectEvidence {
            created: status == 201,
            numeric_tag,
        }),
    })
}
async fn receive_dav(mut res: reqwest::Response) -> Result<Response, Failure> {
    let limit = WRITE_BUDGET.try_with(|_| 130_000).unwrap_or(20_000_000);
    let h = res.headers();
    if h.contains_key("content-range")
        || h.get_all("content-encoding")
            .iter()
            .any(|v| v != "identity")
    {
        return Err(INVALID);
    }
    match res.status().as_u16() {
        207 => (),
        401 => return Err(("unauthorized", 0)),
        403 => return Err(("access", 0)),
        404 | 410 => return Err(("missing", 0)),
        429 | 503 => {
            return Err((
                "retry",
                retry(
                    &header(h, "retry-after").unwrap_or_default(),
                    jiff::Timestamp::now().as_second(),
                ),
            ))
        }
        206 | 200 => return Err(INVALID),
        _ => return Err(NETWORK),
    }
    Ok(Response {
        body: Some(bounded_body(&mut res, limit).await?),
        etag: None,
        modified: None,
        object: None,
    })
}
async fn bounded_body(res: &mut reqwest::Response, max: usize) -> Result<String, Failure> {
    let length = res.content_length();
    if length.is_some_and(|n| n > max as u64) {
        return Err(("limit", 0));
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > max {
            return Err(("limit", 0));
        }
        data.extend_from_slice(&chunk);
    }
    if length.is_some_and(|n| n != data.len() as u64) {
        return Err(INVALID);
    }
    String::from_utf8(data).map_err(|_| INVALID)
}
async fn deadline(
    duration: Duration,
    request: impl std::future::Future<Output = Result<Response, Failure>>,
) -> Result<Response, Failure> {
    tokio::time::timeout(duration, request)
        .await
        .map_err(|_| ("timeout", 0))?
}
fn header(headers: &HeaderMap, key: &str) -> Option<String> {
    headers
        .get(key)?
        .to_str()
        .ok()
        .filter(|v| !v.is_empty() && v.len() <= 1024 && !v.contains("://"))
        .map(str::to_owned)
}
pub(super) async fn receive(
    mut res: reqwest::Response,
    url: &Url,
    conditional: bool,
) -> Result<Response, Failure> {
    match res.status().as_u16() {
        304 if conditional => {
            return Ok(Response {
                body: None,
                etag: None,
                modified: None,
                object: None,
            })
        }
        401 | 403 | 404 | 410 => return Err(("access", 0)),
        429 | 503 => {
            return Err((
                "retry",
                retry(
                    &header(res.headers(), "retry-after").unwrap_or_default(),
                    jiff::Timestamp::now().as_second(),
                ),
            ))
        }
        200 => (),
        _ => return Err(NETWORK),
    }
    // No implicit decompressor or partial representations. Bound actual bytes
    // even for chunked bodies and untrusted Content-Length.
    let h = res.headers();
    if h.contains_key("content-range")
        || h.get_all("content-encoding")
            .iter()
            .any(|v| v != "identity")
    {
        return Err(INVALID);
    }
    let length = res.content_length();
    if length.is_some_and(|len| len > LIMIT as u64) {
        return Err(("limit", 0));
    }
    let etag = header(h, "etag");
    let modified = header(h, "last-modified");
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(("limit", 0));
        }
        bytes.extend_from_slice(&chunk);
    }
    if length.is_some_and(|len| len != bytes.len() as u64) {
        return Err(NETWORK);
    }
    let body = String::from_utf8(bytes).map_err(|_| INVALID)?;
    // Refuse reflected credentials, including folded iCalendar properties.
    let unfolded = body
        .replace("\r\n", "\n")
        .replace("\n ", "")
        .replace("\n\t", "");
    let reflected = unfolded
        .replace("\\,", ",")
        .replace("\\;", ";")
        .to_ascii_lowercase();
    let authority = url.as_str()[8..].split_once('/').ok_or(INVALID)?.0;
    let suffix = &url.as_str()[8 + authority.len()..];
    if [authority.to_string(), format!("{authority}:443")]
        .iter()
        .any(|host| {
            reflected.contains(&format!("{host}{suffix}").to_ascii_lowercase())
                || (url.path() == "/"
                    && reflected.contains(&format!("{host}{}", &suffix[1..]).to_ascii_lowercase()))
        })
    {
        return Err(INVALID);
    }
    Ok(Response {
        body: Some(body),
        etag,
        modified,
        object: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    #[test]
    fn address_and_url_policy() {
        for raw in [
            "http://example.test",
            "https://@example.test",
            "https://u:p@example.test",
            "https://example.test/#",
            "https://127.1",
            "https://0x7f000001",
            "https://a.internal",
            "https://[::1]",
            "https://[::ffff:7f00:1]",
            "https://169.254.169.254",
            "https://168.63.129.16",
            "https://[2001:db8::1]",
            "https://[2002:1234::]",
            "https://192.168.0.1",
        ] {
            assert!(normalize(raw).is_none());
        }
        let a = normalize("webcal://EXAMPLE.test:443/export?q=1").unwrap();
        assert_eq!(a, normalize("https://example.test/export?q=1").unwrap());
        let addr = "8.8.8.8:443".parse().unwrap();
        assert!(pinned(&[
            addr,
            "[2606:4700:4700::1111]:443".parse().unwrap()
        ]));
        assert!(!pinned(&[addr, "[::1]:443".parse().unwrap()]));
        assert_eq!(retry("Sun, 06 Nov 1994 08:49:37 GMT", 784111700), 77);
    }
    #[tokio::test]
    async fn report_requires_untruncated_multistatus() {
        for (status, code) in [
            (200, "format"),
            (206, "format"),
            (301, "network"),
            (401, "unauthorized"),
            (403, "access"),
            (404, "missing"),
            (429, "retry"),
            (503, "retry"),
        ] {
            let response = hyper::Response::builder()
                .status(status)
                .body(String::new())
                .unwrap();
            assert_eq!(receive_dav(response.into()).await.err().unwrap().0, code);
        }
        let response = hyper::Response::builder()
            .status(207)
            .header("content-range", "bytes 0-19/30")
            .body(String::new())
            .unwrap();
        assert_eq!(receive_dav(response.into()).await.err(), Some(INVALID));
    }
    #[tokio::test]
    async fn yandex_readback_evidence_does_not_promote_numeric_etags() {
        for (status, created) in [(200, false), (201, true), (204, false)] {
            let response = hyper::Response::builder().status(status).body("").unwrap();
            let out = receive_object(response.into(), false, false).await.unwrap();
            assert_eq!(out.object.unwrap().created, created);
        }
        for (tag, expects_evidence) in [
            ("1798758186123", true),
            ("17", false),
            ("W/\"1798758186123\"", false),
            ("\"1798758186123\"", false),
        ] {
            let build = || {
                hyper::Response::builder()
                    .status(200)
                    .header("etag", tag)
                    .body("calendar")
                    .unwrap()
                    .into()
            };
            let out = receive_object(build(), false, true).await.unwrap();
            assert_eq!(
                out.object.unwrap().numeric_tag.as_deref(),
                expects_evidence.then_some(tag)
            );
            assert_eq!(out.etag.as_deref(), strong(tag).then_some(tag));
            assert_eq!(
                receive_object(build(), true, false).await.is_ok(),
                strong(tag)
            );
        }
    }
    // Only test clients dial loopback. Production accepts no injected resolver.
    async fn synthetic(status: u16, headers: &str, body: &str) -> Result<Response, Failure> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let reply = format!("HTTP/1.1 {status} Test\r\n{headers}Connection: close\r\n\r\n{body}");
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buf = [0; 1024];
            let _ = socket.read(&mut buf);
            let _ = socket.write_all(reply.as_bytes());
        });
        let response = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
            .get(format!("http://{addr}"))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        let result = receive(
            response,
            &normalize("https://example.test/export?scope=x,y").unwrap(),
            true,
        )
        .await;
        server.join().unwrap();
        result
    }
    #[tokio::test]
    async fn status_limits_and_reflection() {
        assert_eq!(
            deadline(Duration::from_millis(10), async {
                tokio::time::sleep(Duration::from_secs(1)).await;
                synthetic(200, "", "").await
            })
            .await
            .err(),
            Some(("timeout", 0))
        );
        assert!(
            synthetic(200, "", "SUMMARY:https://example.test:443/export?scope=x,y")
                .await
                .is_err()
        );
        let r = synthetic(200, "ETag: v1\r\nLast-Modified: now\r\n", "calendar")
            .await
            .unwrap();
        assert_eq!(r.etag.as_deref(), Some("v1"));
        assert_eq!(r.modified.as_deref(), Some("now"));
        assert!(synthetic(304, "", "").await.unwrap().body.is_none());
        for status in [401, 403, 404, 410] {
            assert_eq!(synthetic(status, "", "").await.err(), Some(("access", 0)))
        }
        assert_eq!(
            synthetic(429, "Retry-After: 999999\r\n", "").await.err(),
            Some(("retry", 86400))
        );
        assert_eq!(
            synthetic(302, "Location: /\r\n", "").await.err(),
            Some(NETWORK)
        );
        assert!(synthetic(200, "Content-Length: 120\r\n", "short")
            .await
            .is_err());
        assert!(synthetic(200, "Content-Encoding: gzip\r\n", "short")
            .await
            .is_err());
        assert_eq!(
            synthetic(200, "", &"a".repeat(LIMIT + 1)).await.err(),
            Some(("limit", 0))
        );
        assert!(synthetic(
            200,
            "",
            "SUMMARY:webcal://EXAMPLE.test/ex\r\n port?scope=x\\,y"
        )
        .await
        .is_err());
    }
}
