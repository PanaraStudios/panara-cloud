// The Docker Engine API over its Unix socket: the running containers and one
// stats sample each, which is all `docker stats --no-stream` asks for.

use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::{Request, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;
use tokio::net::UnixStream;

#[derive(Clone)]
pub struct Engine {
    socket: PathBuf,
}

#[derive(Deserialize)]
pub struct Listed {
    #[serde(rename = "Id", default)]
    pub id: String,
    #[serde(rename = "Names", default)]
    pub names: Option<Vec<String>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct CpuUsage {
    pub total_usage: u64,
    pub percpu_usage: Option<Vec<u64>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct CpuStats {
    pub cpu_usage: CpuUsage,
    pub system_cpu_usage: u64,
    pub online_cpus: u32,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct MemoryStats {
    pub usage: u64,
    pub limit: u64,
    pub stats: Option<HashMap<String, u64>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct NetworkStats {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct BlkioEntry {
    pub op: String,
    pub value: u64,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct BlkioStats {
    pub io_service_bytes_recursive: Option<Vec<BlkioEntry>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Stats {
    pub name: String,
    pub id: String,
    pub cpu_stats: CpuStats,
    pub precpu_stats: CpuStats,
    pub memory_stats: MemoryStats,
    pub networks: Option<HashMap<String, NetworkStats>>,
    pub blkio_stats: BlkioStats,
}

#[derive(Debug)]
pub struct EngineError(pub String);

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn fail(e: impl std::fmt::Display) -> EngineError {
    EngineError(e.to_string())
}

impl Engine {
    /// `DOCKER_HOST` when it names a Unix socket, else the default socket.
    pub fn from_env() -> Self {
        let socket = crate::config::var("DOCKER_HOST")
            .and_then(|host| host.strip_prefix("unix://").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("/var/run/docker.sock"));
        Engine { socket }
    }

    async fn get(&self, path: &str) -> Result<Bytes, EngineError> {
        let stream = UnixStream::connect(&self.socket).await.map_err(fail)?;
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .map_err(fail)?;
        tokio::spawn(connection);
        let request = Request::get(path)
            .header("host", "docker")
            .body(Empty::<Bytes>::new())
            .map_err(fail)?;
        let response = sender.send_request(request).await.map_err(fail)?;
        let status = response.status();
        let body = response
            .into_body()
            .collect()
            .await
            .map_err(fail)?
            .to_bytes();
        if status != StatusCode::OK {
            return Err(EngineError(format!(
                "Docker Engine answered {status}: {}",
                String::from_utf8_lossy(&body).trim()
            )));
        }
        Ok(body)
    }

    /// Running containers, in the Engine's order.
    pub async fn running(&self) -> Result<Vec<Listed>, EngineError> {
        serde_json::from_slice(&self.get("/containers/json").await?).map_err(fail)
    }

    /// One sample of a container. The Engine takes about a second to answer:
    /// it waits for a second reading so the CPU delta is not empty.
    pub async fn stats(&self, id: &str) -> Result<Stats, EngineError> {
        let path = format!("/containers/{id}/stats?stream=0");
        let body = tokio::time::timeout(Duration::from_secs(20), self.get(&path))
            .await
            .map_err(|_| EngineError(format!("no stats for {id} within 20 s")))??;
        serde_json::from_slice(&body).map_err(fail)
    }
}
