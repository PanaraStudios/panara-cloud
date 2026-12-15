// The HTTP side (README.md, HTTP): CORS, bearer authentication and the
// three routes the agent reads.

use crate::buckets::{self, summarise};
use crate::clock::{Moment, SECOND};
use crate::gotext::fixed2;
use crate::store::{self, ServerReading};
use bytes::Bytes;
use http_body_util::Full;
use hyper::header::{HeaderMap, HeaderValue};
use hyper::{Method, Response, StatusCode, Uri};
use rusqlite::Connection;
use serde::Serialize;
use std::sync::{Arc, Mutex};

pub type Body = Full<Bytes>;
pub type Db = Arc<Mutex<Connection>>;

pub struct App {
    pub db: Db,
    pub token: String,
}

const MAX_STEP_SECONDS: i64 = 366 * 86_400;

fn respond(
    status: StatusCode,
    content_type: &'static str,
    body: impl Into<Bytes>,
) -> Response<Body> {
    let mut response = Response::new(Full::new(body.into()));
    *response.status_mut() = status;
    response
        .headers_mut()
        .insert("content-type", HeaderValue::from_static(content_type));
    response
}

fn json(status: StatusCode, body: Vec<u8>) -> Response<Body> {
    respond(status, "application/json", body)
}

fn error(status: StatusCode, message: &str) -> Response<Body> {
    json(
        status,
        crate::json::to_vec(&serde_json::json!({ "error": message })),
    )
}

fn text(status: StatusCode, body: String) -> Response<Body> {
    respond(status, "text/plain; charset=utf-8", body)
}

fn decode(component: &str) -> String {
    let bytes = component.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(byte) => {
                        out.push(byte);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The first non-empty value of `key` in a form-encoded query.
fn param(query: Option<&str>, key: &str) -> Option<String> {
    query?
        .split('&')
        .filter_map(|pair| {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(k) == key).then(|| decode(v))
        })
        .next()
        .filter(|v| !v.is_empty())
}

/// `limit`: `all` is every row (`None`); unparsable is 50.
fn limit(query: Option<&str>) -> Option<i64> {
    match param(query, "limit").as_deref().unwrap_or("50") {
        "all" => None,
        n => Some(n.parse().unwrap_or(50)),
    }
}

fn moment(text: &str) -> Option<Moment> {
    if let Ok(seconds) = text.parse::<f64>() {
        if !seconds.is_finite() || seconds.abs() > 1e11 {
            return None;
        }
        return Some(Moment::from_unix_seconds(seconds));
    }
    Moment::parse_rfc3339(text)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Legacy<'a> {
    cpu: String,
    cpu_model: &'a str,
    cpu_cores: i64,
    cpu_physical_cores: i64,
    cpu_speed: f64,
    os: &'a str,
    distro: &'a str,
    kernel: &'a str,
    arch: &'a str,
    mem_used: String,
    #[serde(rename = "memUsedGB")]
    mem_used_gb: String,
    mem_total: String,
    uptime: i64,
    disk_used: String,
    total_disk: String,
    network_in: String,
    network_out: String,
    timestamp: &'a str,
}

impl<'a> From<&'a ServerReading> for Legacy<'a> {
    fn from(r: &'a ServerReading) -> Self {
        Legacy {
            cpu: fixed2(r.cpu),
            cpu_model: &r.cpu_model,
            cpu_cores: r.cpu_cores,
            cpu_physical_cores: r.cpu_physical_cores,
            cpu_speed: r.cpu_speed,
            os: &r.os,
            distro: &r.distro,
            kernel: &r.kernel,
            arch: &r.arch,
            mem_used: fixed2(r.mem_used),
            mem_used_gb: fixed2(r.mem_used_gb),
            mem_total: fixed2(r.mem_total),
            uptime: r.uptime,
            disk_used: fixed2(r.disk_used),
            total_disk: fixed2(r.total_disk),
            network_in: fixed2(r.network_in),
            network_out: fixed2(r.network_out),
            timestamp: &r.timestamp,
        }
    }
}

/// A list, or `null` when it is empty, as the answers have always been.
fn list<T: Serialize>(items: &[T]) -> Vec<u8> {
    if items.is_empty() {
        b"null".to_vec()
    } else {
        crate::json::to_vec(items)
    }
}

fn html_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '&' => out.push_str("&amp;"),
            '\'' => out.push_str("&#39;"),
            '"' => out.push_str("&#34;"),
            c => out.push(c),
        }
    }
    out
}

impl App {
    async fn with_db<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Connection) -> T + Send + 'static,
    ) -> T {
        let db = self.db.clone();
        tokio::task::spawn_blocking(move || {
            let mut connection = db.lock().unwrap_or_else(|p| p.into_inner());
            work(&mut connection)
        })
        .await
        .expect("a database task does not panic")
    }

    pub async fn handle(&self, method: &Method, uri: &Uri, headers: &HeaderMap) -> Response<Body> {
        let origin = headers.get("origin").is_some_and(|o| !o.is_empty());
        let header = |name: &str| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
        };
        if origin
            && method == Method::OPTIONS
            && !header("access-control-request-method").is_empty()
        {
            let mut response = respond(
                StatusCode::NO_CONTENT,
                "text/plain; charset=utf-8",
                Bytes::new(),
            );
            response.headers_mut().remove("content-type");
            let h = response.headers_mut();
            h.insert(
                "vary",
                HeaderValue::from_static(
                    "Access-Control-Request-Method, Access-Control-Request-Headers, Origin",
                ),
            );
            h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
            h.insert(
                "access-control-allow-methods",
                HeaderValue::from_static("GET,POST,HEAD,PUT,DELETE,PATCH"),
            );
            h.insert(
                "access-control-allow-headers",
                HeaderValue::from_static("Origin,Content-Type,Accept,Authorization"),
            );
            return response;
        }
        let mut response = self.route(method, uri, headers).await;
        if origin {
            let h = response.headers_mut();
            if method == Method::OPTIONS {
                h.append("vary", HeaderValue::from_static("Origin"));
            } else {
                h.insert("access-control-allow-origin", HeaderValue::from_static("*"));
                if let Some(asked) = headers
                    .get("access-control-request-headers")
                    .filter(|v| !v.is_empty())
                {
                    h.insert("access-control-allow-headers", asked.clone());
                }
            }
        }
        response
    }

    fn authorized(&self, headers: &HeaderMap) -> Result<(), Response<Body>> {
        let given = headers
            .get("authorization")
            .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
            .unwrap_or_default();
        if given.is_empty() {
            return Err(error(
                StatusCode::UNAUTHORIZED,
                "Authorization header is required",
            ));
        }
        let Some(token) = given.strip_prefix("Bearer ") else {
            return Err(error(
                StatusCode::UNAUTHORIZED,
                "Invalid authorization format. Use 'Bearer TOKEN'",
            ));
        };
        if !same_token(token.as_bytes(), self.token.as_bytes()) {
            return Err(error(StatusCode::UNAUTHORIZED, "Invalid token"));
        }
        Ok(())
    }

    async fn route(&self, method: &Method, uri: &Uri, headers: &HeaderMap) -> Response<Body> {
        let raw = uri.path();
        let lower = raw.to_ascii_lowercase();
        let path = match lower.trim_end_matches('/') {
            "" => "/",
            p => p,
        };
        let readable = *method == Method::GET || *method == Method::HEAD;
        if path == "/health" && readable {
            return json(StatusCode::OK, br#"{"status":"ok"}"#.to_vec());
        }
        if raw != "/health"
            && let Err(refused) = self.authorized(headers)
        {
            return refused;
        }
        let known = matches!(path, "/health" | "/metrics" | "/metrics/containers");
        if !known {
            return text(
                StatusCode::NOT_FOUND,
                format!("Cannot {method} {}", html_escape(raw)),
            );
        }
        if !readable {
            return text(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed".into());
        }
        match path {
            "/metrics" => self.server_metrics(uri.query()).await,
            _ => self.container_metrics(uri.query()).await,
        }
    }

    async fn server_metrics(&self, query: Option<&str>) -> Response<Body> {
        if ["from", "to", "step"]
            .iter()
            .any(|k| param(query, k).is_some())
        {
            return self.summary(query).await;
        }
        let limit = limit(query);
        match self
            .with_db(move |db| store::newest_server(db, limit))
            .await
        {
            Ok(rows) => json(
                StatusCode::OK,
                list(&rows.iter().map(Legacy::from).collect::<Vec<_>>()),
            ),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to fetch metrics"),
        }
    }

    async fn summary(&self, query: Option<&str>) -> Response<Body> {
        let Some(from) = param(query, "from").as_deref().and_then(moment) else {
            return error(
                StatusCode::BAD_REQUEST,
                "from must be Unix seconds or an RFC 3339 time",
            );
        };
        let Some(to) = param(query, "to").as_deref().and_then(moment) else {
            return error(
                StatusCode::BAD_REQUEST,
                "to must be Unix seconds or an RFC 3339 time",
            );
        };
        let step = param(query, "step").and_then(|s| s.parse::<i64>().ok());
        let Some(step) = step.filter(|s| (1..=MAX_STEP_SECONDS).contains(s)) else {
            return error(
                StatusCode::BAD_REQUEST,
                "step must be a whole number of seconds",
            );
        };
        let step = i128::from(step) * SECOND;
        match self.with_db(move |db| summarise(db, from, to, step)).await {
            Ok(summary) => json(StatusCode::OK, crate::json::to_vec(&summary)),
            Err(buckets::Error::Range(e)) => error(StatusCode::BAD_REQUEST, e.message()),
            Err(buckets::Error::Sql(e)) => {
                crate::log(format!("Error summarising metrics: {e}"));
                error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to fetch metrics")
            }
        }
    }

    async fn container_metrics(&self, query: Option<&str>) -> Response<Body> {
        let Some(name) = param(query, "appName") else {
            return json(StatusCode::OK, b"[]".to_vec());
        };
        let limit = limit(query);
        match self
            .with_db(move |db| store::newest_containers(db, &name, limit))
            .await
        {
            Ok(rows) => json(StatusCode::OK, list(&rows)),
            Err(e) => error(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Error getting container metrics: {e}"),
            ),
        }
    }
}

/// Compares the given token with the configured one in time that depends
/// only on their lengths, so a reply's timing says nothing about how many
/// leading bytes matched.
fn same_token(given: &[u8], expected: &[u8]) -> bool {
    if given.len() != expected.len() {
        return false;
    }
    given
        .iter()
        .zip(expected)
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use serde_json::Value;

    fn start() -> Moment {
        Moment::parse_rfc3339("2026-11-01T00:00:00Z").unwrap()
    }

    fn app(readings: i64) -> App {
        let db = store::memory();
        for i in 0..readings {
            store::save_server(
                &db,
                &ServerReading {
                    timestamp: start().plus(i128::from(i) * 60 * SECOND).rfc3339(),
                    cpu: i as f64,
                    cpu_cores: 2,
                    mem_used: 50.0,
                    mem_used_gb: 4.0,
                    mem_total: 8.0,
                    disk_used: 30.0,
                    total_disk: 80.0,
                    network_in: (i * 60) as f64,
                    network_out: (i * 6) as f64,
                    ..Default::default()
                },
            )
            .unwrap();
        }
        App {
            db: Arc::new(Mutex::new(db)),
            token: "secret".into(),
        }
    }

    async fn call(
        app: &App,
        method: Method,
        target: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, HeaderMap, String) {
        let mut map = HeaderMap::new();
        map.insert("authorization", HeaderValue::from_static("Bearer secret"));
        for (name, value) in headers {
            map.insert(
                hyper::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        let response = app.handle(&method, &target.parse().unwrap(), &map).await;
        let (parts, body) = response.into_parts();
        let body = body.collect().await.unwrap().to_bytes();
        (
            parts.status,
            parts.headers,
            String::from_utf8(body.to_vec()).unwrap(),
        )
    }

    async fn get(app: &App, target: &str) -> (StatusCode, String) {
        let (status, _, body) = call(app, Method::GET, target, &[]).await;
        (status, body)
    }

    #[tokio::test]
    async fn limit_answers_an_array_of_readings() {
        let app = app(120);
        for (query, want) in [
            ("", 50),
            ("?limit=10", 10),
            ("?limit=all", 120),
            ("?limit=nonsense", 50),
            ("?limit=", 50),
            ("?limit=-1", 120),
        ] {
            let (status, body) = get(&app, &format!("/metrics{query}")).await;
            let rows: Vec<Value> = serde_json::from_str(&body).unwrap();
            assert_eq!((status, rows.len()), (StatusCode::OK, want), "{query}");
        }
        let (_, body) = get(&app, "/metrics?limit=2").await;
        let rows: Vec<Value> = serde_json::from_str(&body).unwrap();
        // Oldest first, numbers as the two-decimal strings they have always been.
        assert_eq!(
            (rows[0]["cpu"].as_str(), rows[1]["cpu"].as_str()),
            (Some("118.00"), Some("119.00"))
        );
        assert_eq!(rows[1]["networkIn"], "7140.00");
        assert_eq!(rows[1]["timestamp"], "2026-11-01T01:59:00Z");
        assert!(body.starts_with(r#"[{"cpu":"118.00","cpuModel":"","cpuCores":2,"cpuPhysicalCores":0,"cpuSpeed":0,"os":"","distro":"","kernel":"","arch":"","memUsed":"50.00","memUsedGB":"4.00","memTotal":"8.00","uptime":0,"diskUsed":"30.00","totalDisk":"80.00","networkIn":"7080.00","networkOut":"708.00","timestamp":"2026-11-01T01:58:00Z"}"#), "{body}");
        assert_eq!(get(&app, "/metrics?limit=0").await.1, "null");
        assert_eq!(get(&self::app(0), "/metrics").await.1, "null");
    }

    #[tokio::test]
    async fn range_answers_buckets() {
        let app = app(120);
        let (from, to) = (start().0 / SECOND, start().0 / SECOND + 7200);
        for query in [
            format!("?from={from}&to={to}&step=1800"),
            format!("?from={from}&to={to}&step=1800&limit=120"),
            format!("?from={from}.0&to={to}e0&step=%2B1800"),
            "?from=2026-11-01T00:00:00Z&to=2026-11-01T02:00:00Z&step=1800".into(),
            "?from=2026-11-01T05:30:00%2B05:30&to=2026-11-01T07:30:00%2B05:30&step=1800".into(),
        ] {
            let (status, body) = get(&app, &format!("/metrics{query}")).await;
            assert_eq!(status, StatusCode::OK, "{query}: {body}");
            let v: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(
                (v["from"].as_i64(), v["to"].as_i64(), v["step"].as_i64()),
                (Some(from as i64), Some(to as i64), Some(1800))
            );
            let buckets = v["buckets"].as_array().unwrap();
            assert_eq!(buckets.len(), 4, "{query}");
            let second = &buckets[1];
            assert_eq!(second["start"].as_i64(), Some(from as i64 + 1800));
            assert_eq!(
                (
                    second["count"].as_i64(),
                    second["cpu"]["avg"].as_f64(),
                    second["cpu"]["max"].as_f64()
                ),
                (Some(30), Some(44.5), Some(59.0))
            );
            assert_eq!(second["networkIn"]["max"].as_f64(), Some(1.0));
            assert_eq!(
                (
                    v["latest"]["cpu"].as_f64(),
                    v["latest"]["timestamp"].as_str()
                ),
                (Some(119.0), Some("2026-11-01T01:59:00Z"))
            );
        }
        let (_, body) = get(
            &app,
            &format!("/metrics?from={}&to={}&step=60", from + 7140, from + 7200),
        )
        .await;
        assert_eq!(
            body,
            r#"{"from":1793498340,"to":1793498400,"step":60,"buckets":[{"start":1793498340,"first":1793498340,"last":1793498340,"count":1,"cpu":{"avg":119,"min":119,"max":119},"cpuMaxAt":1793498340,"memUsed":{"avg":50,"min":50,"max":50},"diskUsed":{"avg":30,"min":30,"max":30},"networkIn":{"avg":1,"min":1,"max":1},"networkOut":{"avg":0.1,"min":0.1,"max":0.1}}],"latest":{"timestamp":"2026-11-01T01:59:00Z","cpu":119,"cpuCores":2,"memUsed":50,"memUsedGB":4,"memTotal":8,"diskUsed":30,"totalDisk":80,"networkIn":1,"networkOut":0.1}}"#
        );
    }

    #[tokio::test]
    async fn bad_ranges_are_refused() {
        let app = app(5);
        let (from, to) = (start().0 / SECOND, start().0 / SECOND + 3600);
        for (query, message) in [
            (
                format!("?from={from}&to={to}"),
                "step must be a whole number of seconds",
            ),
            (
                format!("?from={from}&step=60"),
                "to must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?to={to}&step=60"),
                "from must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?from={from}&to={to}&step=0"),
                "step must be a whole number of seconds",
            ),
            (
                format!("?from={from}&to={to}&step=1.5"),
                "step must be a whole number of seconds",
            ),
            (
                format!("?from={from}&to={to}&step=31622401"),
                "step must be a whole number of seconds",
            ),
            (
                format!("?from={to}&to={from}&step=60"),
                "from must be before to",
            ),
            (
                format!("?from=yesterday&to={to}&step=60"),
                "from must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?from=NaN&to={to}&step=60"),
                "from must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?from=1e12&to={to}&step=60"),
                "from must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?from=2026-11-01T05:30:00+05:30&to={to}&step=60"),
                "from must be Unix seconds or an RFC 3339 time",
            ),
            (
                format!("?from={from}&to={}&step=1", from + 86400 * 30),
                "the range holds too many buckets of this step",
            ),
        ] {
            let (status, body) = get(&app, &format!("/metrics{query}")).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
            assert_eq!(
                body,
                crate::json::to_string(&serde_json::json!({ "error": message })),
                "{query}"
            );
        }
    }

    #[tokio::test]
    async fn authentication_and_routes() {
        let app = app(1);
        let bare = |headers: &[(&str, &str)]| {
            let mut map = HeaderMap::new();
            for (n, v) in headers {
                map.insert(
                    hyper::header::HeaderName::from_bytes(n.as_bytes()).unwrap(),
                    HeaderValue::from_str(v).unwrap(),
                );
            }
            map
        };
        for (headers, message) in [
            (bare(&[]), "Authorization header is required"),
            (
                bare(&[("authorization", "")]),
                "Authorization header is required",
            ),
            (
                bare(&[("authorization", "Token secret")]),
                "Invalid authorization format. Use 'Bearer TOKEN'",
            ),
            (
                bare(&[("authorization", "bearer secret")]),
                "Invalid authorization format. Use 'Bearer TOKEN'",
            ),
            (
                bare(&[("authorization", "Bearer secret ")]),
                "Invalid token",
            ),
            (
                bare(&[("authorization", "Bearer  secret")]),
                "Invalid token",
            ),
        ] {
            let response = app
                .handle(&Method::GET, &"/metrics".parse().unwrap(), &headers)
                .await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            assert_eq!(
                body,
                crate::json::to_string(&serde_json::json!({ "error": message }))
            );
        }
        let health = app
            .handle(&Method::GET, &"/health".parse().unwrap(), &bare(&[]))
            .await;
        assert_eq!(health.status(), StatusCode::OK);
        assert_eq!(
            health.into_body().collect().await.unwrap().to_bytes(),
            r#"{"status":"ok"}"#
        );
        let shouting = app
            .handle(&Method::GET, &"/HEALTH/".parse().unwrap(), &bare(&[]))
            .await;
        assert_eq!(shouting.status(), StatusCode::OK);
        let posted = app
            .handle(&Method::POST, &"/HEALTH".parse().unwrap(), &bare(&[]))
            .await;
        assert_eq!(posted.status(), StatusCode::UNAUTHORIZED);
        let posted = app
            .handle(&Method::POST, &"/health".parse().unwrap(), &bare(&[]))
            .await;
        assert_eq!(posted.status(), StatusCode::METHOD_NOT_ALLOWED);

        assert_eq!(get(&app, "/Metrics/").await.0, StatusCode::OK);
        let (status, headers, body) = call(&app, Method::GET, "/nope?x=1", &[]).await;
        assert_eq!(
            (status, body.as_str()),
            (StatusCode::NOT_FOUND, "Cannot GET /nope")
        );
        assert_eq!(headers["content-type"], "text/plain; charset=utf-8");
        let (status, _, body) = call(&app, Method::DELETE, "/metrics", &[]).await;
        assert_eq!(
            (status, body.as_str()),
            (StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed")
        );
        let (status, headers, _) = call(&app, Method::GET, "/metrics", &[]).await;
        assert_eq!(
            (status, &headers["content-type"]),
            (
                StatusCode::OK,
                &HeaderValue::from_static("application/json")
            )
        );
        assert!(!headers.contains_key("access-control-allow-origin"));
    }

    #[tokio::test]
    async fn cors() {
        let app = app(1);
        let (status, headers, _) = call(
            &app,
            Method::GET,
            "/metrics",
            &[("origin", "https://x.example.test")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers["access-control-allow-origin"], "*");

        let (status, headers, body) = call(
            &app,
            Method::OPTIONS,
            "/metrics",
            &[
                ("origin", "https://x.example.test"),
                ("access-control-request-method", "GET"),
                ("authorization", ""),
            ],
        )
        .await;
        assert_eq!((status, body.as_str()), (StatusCode::NO_CONTENT, ""));
        assert_eq!(
            headers["access-control-allow-methods"],
            "GET,POST,HEAD,PUT,DELETE,PATCH"
        );
        assert_eq!(
            headers["access-control-allow-headers"],
            "Origin,Content-Type,Accept,Authorization"
        );
        assert_eq!(
            headers["vary"],
            "Access-Control-Request-Method, Access-Control-Request-Headers, Origin"
        );
    }

    #[tokio::test]
    async fn container_metrics() {
        let app = app(0);
        assert_eq!(
            get(&app, "/metrics/containers?limit=5").await,
            (StatusCode::OK, "[]".into())
        );
        assert_eq!(
            get(&app, "/metrics/containers?appName=app").await,
            (StatusCode::OK, "null".into())
        );
        {
            let db = app.db.lock().unwrap();
            for (i, name) in ["app", "app.1.x", "app-other"].iter().enumerate() {
                store::save_container(
                    &db,
                    &store::ContainerReading {
                        timestamp: format!("2026-11-01T00:00:0{i}Z"),
                        name: name.to_string(),
                        cpu: i as f64,
                        ..Default::default()
                    },
                )
                .unwrap();
            }
        }
        let (status, body) = get(&app, "/metrics/containers?appName=%2Fapp&limit=all").await;
        assert_eq!(status, StatusCode::OK);
        let rows: Vec<Value> = serde_json::from_str(&body).unwrap();
        assert_eq!(
            rows.iter()
                .map(|r| r["CPU"].as_f64().unwrap())
                .collect::<Vec<_>>(),
            [0.0, 1.0]
        );
        let (_, body) = get(&app, "/metrics/containers?appName=app&limit=1").await;
        assert!(
            body.starts_with(r#"[{"timestamp":"2026-11-01T00:00:01Z","CPU":1,"Memory":{"#),
            "{body}"
        );
    }

    #[test]
    fn query_decoding() {
        assert_eq!(param(Some("a=1&a=2"), "a").as_deref(), Some("1"));
        assert_eq!(param(Some("a=&a=2"), "a"), None);
        assert_eq!(
            param(Some("x+y=a+b%2Bc%zz%"), "x y").as_deref(),
            Some("a b+c%zz%")
        );
        assert_eq!(param(None, "a"), None);
    }
}
