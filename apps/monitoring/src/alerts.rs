// Threshold alerts posted to the panel's callback (README.md, Alerts).

use crate::config::Config;
use crate::gotext::fixed2;
use crate::store::ServerReading;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::{Method, Request, StatusCode, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde::Serialize;
use std::time::Duration;

type Connector = hyper_rustls::HttpsConnector<HttpConnector>;

pub struct Alerts {
    client: Client<Connector, Full<Bytes>>,
    callback: String,
    token: String,
    server_type: String,
    cpu: f64,
    memory: f64,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "PascalCase")]
pub struct Alert {
    pub server_type: String,
    #[serde(rename = "Type")]
    pub kind: &'static str,
    pub value: f64,
    pub threshold: f64,
    pub message: String,
    pub timestamp: String,
    pub token: String,
}

#[derive(Serialize)]
struct Envelope<'a> {
    json: &'a Alert,
}

impl Alerts {
    pub fn new(config: &Config) -> Self {
        let mut http = HttpConnector::new();
        http.enforce_http(false);
        http.set_connect_timeout(Some(Duration::from_secs(30)));
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_webpki_roots()
            .https_or_http()
            .enable_http1()
            .wrap_connector(http);
        Alerts {
            client: Client::builder(TokioExecutor::new()).build(connector),
            callback: config.server.url_callback.clone(),
            token: config.server.token.clone(),
            server_type: config.server.server_type.clone(),
            cpu: config.server.thresholds.cpu as f64,
            memory: config.server.thresholds.memory as f64,
        }
    }

    /// The alerts a reading raises: CPU first, then memory.
    pub fn due(&self, r: &ServerReading) -> Vec<Alert> {
        let mut due = Vec::new();
        for (kind, label, value, threshold) in [
            ("CPU", "CPU", r.cpu, self.cpu),
            ("Memory", "Memory", r.mem_used, self.memory),
        ] {
            if threshold > 0.0 && value > threshold {
                due.push(Alert {
                    server_type: self.server_type.clone(),
                    kind,
                    value,
                    threshold,
                    message: format!(
                        "{label} usage ({}%) exceeded threshold ({}%)",
                        fixed2(value),
                        fixed2(threshold)
                    ),
                    timestamp: r.timestamp.clone(),
                    token: self.token.clone(),
                });
            }
        }
        due
    }

    /// Sends what the reading raises; a failed CPU alert skips the memory one.
    pub async fn check(&self, r: &ServerReading) -> Result<(), String> {
        for alert in self.due(r) {
            let kind = if alert.kind == "CPU" { "CPU" } else { "memory" };
            self.send(&alert)
                .await
                .map_err(|e| format!("failed to send {kind} alert: {e}"))?;
        }
        Ok(())
    }

    async fn send(&self, alert: &Alert) -> Result<(), String> {
        let body = Bytes::from(crate::json::to_vec(&Envelope { json: alert }));
        let mut uri: Uri = self.callback.parse().map_err(|e| format!("{e}"))?;
        let mut method = Method::POST;
        for _ in 0..=10 {
            let request = Request::builder()
                .method(method.clone())
                .uri(uri.clone())
                .header("content-type", "application/json")
                .header("user-agent", "panara-cloud-monitoring")
                .body(if method == Method::POST {
                    Full::new(body.clone())
                } else {
                    Full::default()
                })
                .map_err(|e| e.to_string())?;
            let response = self
                .client
                .request(request)
                .await
                .map_err(|e| e.to_string())?;
            let status = response.status();
            if status.is_redirection()
                && let Some(location) = response
                    .headers()
                    .get("location")
                    .and_then(|l| l.to_str().ok())
            {
                uri = resolve(&uri, location)?;
                if matches!(
                    status,
                    StatusCode::MOVED_PERMANENTLY | StatusCode::FOUND | StatusCode::SEE_OTHER
                ) {
                    method = Method::GET;
                }
                continue;
            }
            let text = response
                .into_body()
                .collect()
                .await
                .map(|b| b.to_bytes())
                .unwrap_or_default();
            if status != StatusCode::OK {
                return Err(format!(
                    "received non-OK response status: {status}, body: {}",
                    String::from_utf8_lossy(&text)
                ));
            }
            return Ok(());
        }
        Err("stopped after 10 redirects".into())
    }
}

fn resolve(base: &Uri, location: &str) -> Result<Uri, String> {
    if location.contains("://") {
        return location.parse().map_err(|e| format!("{e}"));
    }
    let scheme = base.scheme_str().unwrap_or("http");
    let authority = base.authority().map(|a| a.as_str()).unwrap_or("");
    let path = if location.starts_with('/') {
        location.to_string()
    } else {
        let current = base.path();
        format!(
            "{}{location}",
            &current[..current.rfind('/').map_or(0, |i| i + 1)]
        )
    };
    format!("{scheme}://{authority}{path}")
        .parse()
        .map_err(|e| format!("{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alerts(cpu: i64, memory: i64) -> Alerts {
        let mut config = Config::default();
        config.server.url_callback = "http://127.0.0.1:9/alert".into();
        config.server.token = "secret".into();
        config.server.server_type = "Panel".into();
        config.server.thresholds.cpu = cpu;
        config.server.thresholds.memory = memory;
        Alerts::new(&config)
    }

    fn reading(cpu: f64, mem: f64) -> ServerReading {
        ServerReading {
            timestamp: "2026-11-01T00:00:00.5Z".into(),
            cpu,
            mem_used: mem,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn thresholds() {
        assert!(alerts(0, 0).due(&reading(100.0, 100.0)).is_empty());
        assert!(alerts(90, 80).due(&reading(90.0, 80.0)).is_empty());
        let due = alerts(90, 80).due(&reading(93.1, 80.5));
        assert_eq!(due.len(), 2);
        assert_eq!(
            crate::json::to_string(&Envelope { json: &due[0] }),
            r#"{"json":{"ServerType":"Panel","Type":"CPU","Value":93.1,"Threshold":90,"Message":"CPU usage (93.10%) exceeded threshold (90.00%)","Timestamp":"2026-11-01T00:00:00.5Z","Token":"secret"}}"#
        );
        assert_eq!(due[1].kind, "Memory");
        assert_eq!(
            due[1].message,
            "Memory usage (80.50%) exceeded threshold (80.00%)"
        );
        assert_eq!(alerts(0, 50).due(&reading(100.0, 60.0)).len(), 1);
    }

    #[test]
    fn redirect_targets() {
        let base: Uri = "https://panel.example.test/live/monitoring/alert"
            .parse()
            .unwrap();
        assert_eq!(
            resolve(&base, "/x").unwrap(),
            "https://panel.example.test/x"
        );
        assert_eq!(
            resolve(&base, "y").unwrap(),
            "https://panel.example.test/live/monitoring/y"
        );
        assert_eq!(
            resolve(&base, "http://other.example.test/z").unwrap(),
            "http://other.example.test/z"
        );
    }
}
