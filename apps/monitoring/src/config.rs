// METRICS_CONFIG and the optional .env file it may come from (README.md,
// Configuration).

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

/// A setting from the environment, else from `./.env`; empty is unset.
pub fn var(name: &str) -> Option<String> {
    static FILE: OnceLock<HashMap<String, String>> = OnceLock::new();
    std::env::var(name)
        .ok()
        .or_else(|| {
            FILE.get_or_init(|| {
                std::fs::read_to_string(".env")
                    .map(|text| dotenv(&text).into_iter().rev().collect())
                    .unwrap_or_default()
            })
            .get(name)
            .cloned()
        })
        .filter(|v| !v.is_empty())
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Config {
    pub server: Server,
    pub containers: Containers,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Server {
    #[serde(rename = "type")]
    pub server_type: String,
    pub refresh_rate: i64,
    pub port: i64,
    pub token: String,
    pub url_callback: String,
    pub cron_job: String,
    pub retention_days: i64,
    pub thresholds: Thresholds,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Thresholds {
    pub cpu: i64,
    pub memory: i64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Containers {
    pub refresh_rate: i64,
    pub services: Services,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Services {
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}

impl Config {
    pub fn parse(json: &str) -> Result<Self, String> {
        if json.is_empty() {
            return Err("METRICS_CONFIG environment variable is required".into());
        }
        let config: Config =
            serde_json::from_str(json).map_err(|e| format!("Error parsing METRICS_CONFIG: {e}"))?;
        if config.server.token.is_empty() || config.server.url_callback.is_empty() {
            return Err("token and urlCallback are required in the configuration".into());
        }
        if config.server.refresh_rate <= 0 {
            return Err("server.refreshRate must be a positive number of seconds".into());
        }
        Ok(config)
    }

    pub fn port(&self) -> i64 {
        if self.server.port == 0 {
            3001
        } else {
            self.server.port
        }
    }

    pub fn container_refresh(&self) -> i64 {
        if self.containers.refresh_rate == 0 {
            60
        } else {
            self.containers.refresh_rate
        }
    }
}

/// METRICS_CONFIG for the log, with the token hidden.
pub fn redacted(json: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(json) {
        Ok(mut value) => {
            if let Some(token) = value.pointer_mut("/server/token")
                && token.is_string()
            {
                *token = "***".into();
            }
            value.to_string()
        }
        Err(_) => "(not valid JSON)".into(),
    }
}

/// `KEY=value` pairs of a .env file, in order.
pub fn dotenv(text: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let (line, after) = rest.split_once('\n').unwrap_or((rest, ""));
        rest = after;
        let line = line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim().to_string();
        let value = value.trim_start();
        let quote = value.chars().next().filter(|c| *c == '\'' || *c == '"');
        let Some(quote) = quote else {
            let bare = value.split(" #").next().unwrap_or("").trim();
            pairs.push((key, bare.to_string()));
            continue;
        };
        // A quoted value may run over several lines.
        let mut body = value[1..].to_string();
        let mut source = rest;
        let mut closed = None;
        loop {
            if let Some(end) = closing(&body, quote) {
                closed = Some(end);
                break;
            }
            if source.is_empty() {
                break;
            }
            let (next, after) = source.split_once('\n').unwrap_or((source, ""));
            body.push('\n');
            body.push_str(next);
            source = after;
        }
        let Some(end) = closed else {
            continue;
        };
        rest = source;
        let raw = &body[..end];
        let value = if quote == '"' {
            raw.replace("\\n", "\n")
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
        } else {
            raw.to_string()
        };
        pairs.push((key, value));
    }
    pairs
}

fn closing(body: &str, quote: char) -> Option<usize> {
    let mut escaped = false;
    for (i, c) in body.char_indices() {
        if quote == '"' && c == '\\' && !escaped {
            escaped = true;
            continue;
        }
        if c == quote && !escaped {
            return Some(i);
        }
        escaped = false;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const AGENT: &str = r#"{"server":{"type":"Remote","refreshRate":60,"port":4500,"token":"t0ken","urlCallback":"https://panel.example.test/live/monitoring/alert","retentionDays":2,"cronJob":"0 0 * * *","thresholds":{"cpu":90,"memory":0}},"containers":{"refreshRate":60,"services":{"include":["app-a1b2"],"exclude":[]}}}"#;

    #[test]
    fn what_the_agent_sends() {
        let c = Config::parse(AGENT).unwrap();
        assert_eq!(c.server.server_type, "Remote");
        assert_eq!(
            (c.server.refresh_rate, c.port(), c.server.retention_days),
            (60, 4500, 2)
        );
        assert_eq!(
            (c.server.thresholds.cpu, c.server.thresholds.memory),
            (90, 0)
        );
        assert_eq!(c.containers.services.include, ["app-a1b2"]);
        assert_eq!(c.container_refresh(), 60);
    }

    #[test]
    fn defaults_and_refusals() {
        let minimal = Config::parse(
            r#"{"server":{"token":"x","urlCallback":"u","refreshRate":5},"extra":1}"#,
        )
        .unwrap();
        assert_eq!((minimal.port(), minimal.container_refresh()), (3001, 60));
        assert!(minimal.containers.services.include.is_empty());
        for bad in [
            "",
            "{",
            r#"{"server":{"token":"x","refreshRate":5}}"#,
            r#"{"server":{"token":"x","urlCallback":"u","refreshRate":0}}"#,
            r#"{"server":{"token":"x","urlCallback":"u","refreshRate":2.5}}"#,
            r#"{"server":{"token":"x","urlCallback":"u","refreshRate":5,"port":"80"}}"#,
        ] {
            assert!(Config::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_token_stays_out_of_the_log() {
        let logged = redacted(AGENT);
        assert!(!logged.contains("t0ken"));
        assert!(logged.contains(r#""token":"***""#));
    }

    #[test]
    fn env_files() {
        let text = "# comment\nexport A=1\nB = two words # note\nMETRICS_CONFIG='{\n  \"server\": {}\n}'\nC=\"x\\ny \\\"q\\\"\"\nD='unclosed\n";
        assert_eq!(
            dotenv(text),
            [
                ("A".to_string(), "1".to_string()),
                ("B".to_string(), "two words".to_string()),
                (
                    "METRICS_CONFIG".to_string(),
                    "{\n  \"server\": {}\n}".to_string()
                ),
                ("C".to_string(), "x\ny \"q\"".to_string()),
            ]
        );
    }
}
