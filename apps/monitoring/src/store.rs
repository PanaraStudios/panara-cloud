// The SQLite file the agent bind-mounts at /app/monitoring.db. Its tables,
// columns and text formats are shared with every collector image that has
// written it, so an update keeps the history and a rollback can still read
// it (see README.md, Database).

use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Deserializer, Serialize};
use std::path::Path;
use std::time::Duration;

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS server_metrics (
        timestamp TEXT PRIMARY KEY,
        cpu REAL,
        cpu_model TEXT,
        cpu_cores INTEGER,
        cpu_physical_cores INTEGER,
        cpu_speed REAL,
        os TEXT,
        distro TEXT,
        kernel TEXT,
        arch TEXT,
        mem_used REAL,
        mem_used_gb REAL,
        mem_total REAL,
        uptime INTEGER,
        disk_used REAL,
        total_disk REAL,
        network_in REAL,
        network_out REAL
    );
    CREATE TABLE IF NOT EXISTS container_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        container_id TEXT NOT NULL,
        container_name TEXT NOT NULL,
        metrics_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_container_metrics_timestamp ON container_metrics(timestamp);
    CREATE INDEX IF NOT EXISTS idx_container_metrics_name ON container_metrics(container_name);
";

const SERVER_COLUMNS: &str = "timestamp, cpu, cpu_model, cpu_cores, cpu_physical_cores, cpu_speed, \
    os, distro, kernel, arch, mem_used, mem_used_gb, mem_total, uptime, disk_used, total_disk, \
    network_in, network_out";

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    // The journal stays a rollback journal: the agent mounts only the
    // database file, so a WAL file would live and die with the container.
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch(SCHEMA)?;
    Ok(db)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ServerReading {
    pub timestamp: String,
    pub cpu: f64,
    pub cpu_model: String,
    pub cpu_cores: i64,
    pub cpu_physical_cores: i64,
    pub cpu_speed: f64,
    pub os: String,
    pub distro: String,
    pub kernel: String,
    pub arch: String,
    pub mem_used: f64,
    pub mem_used_gb: f64,
    pub mem_total: f64,
    pub uptime: i64,
    pub disk_used: f64,
    pub total_disk: f64,
    pub network_in: f64,
    pub network_out: f64,
}

impl ServerReading {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(ServerReading {
            timestamp: row.get(0)?,
            cpu: row.get(1)?,
            cpu_model: row.get(2)?,
            cpu_cores: row.get(3)?,
            cpu_physical_cores: row.get(4)?,
            cpu_speed: row.get(5)?,
            os: row.get(6)?,
            distro: row.get(7)?,
            kernel: row.get(8)?,
            arch: row.get(9)?,
            mem_used: row.get(10)?,
            mem_used_gb: row.get(11)?,
            mem_total: row.get(12)?,
            uptime: row.get(13)?,
            disk_used: row.get(14)?,
            total_disk: row.get(15)?,
            network_in: row.get(16)?,
            network_out: row.get(17)?,
        })
    }
}

pub fn save_server(db: &Connection, r: &ServerReading) -> rusqlite::Result<()> {
    db.execute(
        &format!(
            "INSERT INTO server_metrics ({SERVER_COLUMNS}) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ),
        params![
            r.timestamp,
            r.cpu,
            r.cpu_model,
            r.cpu_cores,
            r.cpu_physical_cores,
            r.cpu_speed,
            r.os,
            r.distro,
            r.kernel,
            r.arch,
            r.mem_used,
            r.mem_used_gb,
            r.mem_total,
            r.uptime,
            r.disk_used,
            r.total_disk,
            r.network_in,
            r.network_out
        ],
    )?;
    Ok(())
}

/// The newest `limit` readings (all of them for `None`; SQLite treats a
/// negative limit the same way), oldest first.
pub fn newest_server(db: &Connection, limit: Option<i64>) -> rusqlite::Result<Vec<ServerReading>> {
    let mut statement = db.prepare_cached(&format!(
        "WITH recent AS (SELECT {SERVER_COLUMNS} FROM server_metrics ORDER BY timestamp DESC LIMIT ?) \
         SELECT * FROM recent ORDER BY timestamp ASC"
    ))?;
    statement
        .query_map([limit.unwrap_or(-1)], ServerReading::from_row)?
        .collect()
}

fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(d: D) -> Result<T, D::Error> {
    Option::<T>::deserialize(d).map(Option::unwrap_or_default)
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ContainerReading {
    #[serde(deserialize_with = "nullable")]
    pub timestamp: String,
    #[serde(rename = "CPU", deserialize_with = "nullable")]
    pub cpu: f64,
    #[serde(rename = "Memory", deserialize_with = "nullable")]
    pub memory: Memory,
    #[serde(rename = "Network", deserialize_with = "nullable")]
    pub network: Network,
    #[serde(rename = "BlockIO", deserialize_with = "nullable")]
    pub block_io: BlockIo,
    #[serde(rename = "Container", deserialize_with = "nullable")]
    pub container: String,
    #[serde(rename = "ID", deserialize_with = "nullable")]
    pub id: String,
    #[serde(rename = "Name", deserialize_with = "nullable")]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Memory {
    #[serde(deserialize_with = "nullable")]
    pub percentage: f64,
    #[serde(deserialize_with = "nullable")]
    pub used: f64,
    #[serde(deserialize_with = "nullable")]
    pub total: f64,
    #[serde(deserialize_with = "nullable")]
    pub used_unit: String,
    #[serde(deserialize_with = "nullable")]
    pub total_unit: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Network {
    #[serde(deserialize_with = "nullable")]
    pub input: f64,
    #[serde(deserialize_with = "nullable")]
    pub output: f64,
    #[serde(deserialize_with = "nullable")]
    pub input_unit: String,
    #[serde(deserialize_with = "nullable")]
    pub output_unit: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BlockIo {
    #[serde(deserialize_with = "nullable")]
    pub read: f64,
    #[serde(deserialize_with = "nullable")]
    pub write: f64,
    #[serde(deserialize_with = "nullable")]
    pub read_unit: String,
    #[serde(deserialize_with = "nullable")]
    pub write_unit: String,
}

pub fn save_container(db: &Connection, reading: &ContainerReading) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO container_metrics (timestamp, container_id, container_name, metrics_json) \
         VALUES (?, ?, ?, ?)",
        params![
            reading.timestamp,
            reading.id,
            reading.name,
            crate::json::to_string(reading)
        ],
    )?;
    Ok(())
}

#[derive(Debug)]
pub enum ReadError {
    Sql(rusqlite::Error),
    Json(serde_json::Error),
}

impl std::fmt::Display for ReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            ReadError::Sql(e) => e.fmt(f),
            ReadError::Json(e) => e.fmt(f),
        }
    }
}

impl From<rusqlite::Error> for ReadError {
    fn from(e: rusqlite::Error) -> Self {
        ReadError::Sql(e)
    }
}

/// Readings of one application: its container (`name`) or the tasks of its
/// Swarm service (`name.<slot>.<task>`), newest `limit` by the row's time,
/// then in the order of the reading's own timestamp.
pub fn newest_containers(
    db: &Connection,
    name: &str,
    limit: Option<i64>,
) -> Result<Vec<ContainerReading>, ReadError> {
    let name = name.strip_prefix('/').unwrap_or(name);
    let mut statement = db.prepare_cached(
        "WITH recent AS (
             SELECT metrics_json FROM container_metrics
             WHERE container_name = ? OR container_name LIKE ?
             ORDER BY timestamp DESC LIMIT ?
         )
         SELECT metrics_json FROM recent ORDER BY json_extract(metrics_json, '$.timestamp') ASC",
    )?;
    let rows = statement.query_map(
        params![name, format!("{name}.%"), limit.unwrap_or(-1)],
        |row| row.get::<_, String>(0),
    )?;
    let mut readings = Vec::new();
    for row in rows {
        readings.push(serde_json::from_str(&row?).map_err(ReadError::Json)?);
    }
    Ok(readings)
}

/// Deletes both tables' rows from before `cutoff` (a stored-format
/// timestamp), container rows first.
pub fn delete_before(db: &Connection, cutoff: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM container_metrics WHERE timestamp < ?",
        [cutoff],
    )?;
    db.execute("DELETE FROM server_metrics WHERE timestamp < ?", [cutoff])?;
    Ok(())
}

#[cfg(test)]
pub fn memory() -> Connection {
    let db = Connection::open_in_memory().expect("in-memory database");
    db.execute_batch(SCHEMA).expect("schema");
    db
}

#[cfg(test)]
mod tests {
    use super::*;

    fn container(at: &str, name: &str, cpu: f64) -> ContainerReading {
        ContainerReading {
            timestamp: at.into(),
            cpu,
            container: "7428f5a49039".into(),
            id: "7428f5a49039".into(),
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn server_readings_newest_first_then_oldest_first() {
        let db = memory();
        for i in 0..5 {
            let reading = ServerReading {
                timestamp: format!("2026-11-01T00:0{i}:00Z"),
                cpu: f64::from(i),
                ..Default::default()
            };
            save_server(&db, &reading).unwrap();
        }
        let two = newest_server(&db, Some(2)).unwrap();
        assert_eq!(two.iter().map(|r| r.cpu).collect::<Vec<_>>(), [3.0, 4.0]);
        assert_eq!(newest_server(&db, None).unwrap().len(), 5);
        assert_eq!(newest_server(&db, Some(-3)).unwrap().len(), 5);
        assert!(newest_server(&db, Some(0)).unwrap().is_empty());
    }

    #[test]
    fn a_null_text_column_is_an_error() {
        let db = memory();
        db.execute(
            "INSERT INTO server_metrics (timestamp, cpu) VALUES ('2026-11-01T00:00:00Z', 1)",
            [],
        )
        .unwrap();
        assert!(newest_server(&db, Some(5)).is_err());
    }

    #[test]
    fn container_readings_match_the_service_and_its_tasks() {
        let db = memory();
        for (at, name, cpu) in [
            ("2026-11-01T00:00:02Z", "app-a1b2", 2.0),
            ("2026-11-01T00:00:01Z", "app-a1b2.1.xyz", 1.0),
            ("2026-11-01T00:00:03Z", "APP-A1B2.2.abc", 3.0),
            ("2026-11-01T00:00:04Z", "app-a1b2-db", 4.0),
            ("2026-11-01T00:00:05Z", "other", 5.0),
        ] {
            save_container(&db, &container(at, name, cpu)).unwrap();
        }
        let all = newest_containers(&db, "/app-a1b2", None).unwrap();
        assert_eq!(
            all.iter().map(|r| r.cpu).collect::<Vec<_>>(),
            [1.0, 2.0, 3.0]
        );
        let newest = newest_containers(&db, "app-a1b2", Some(2)).unwrap();
        assert_eq!(newest.iter().map(|r| r.cpu).collect::<Vec<_>>(), [2.0, 3.0]);
    }

    #[test]
    fn stored_json_keeps_its_shape() {
        let db = memory();
        let mut reading = container("2026-11-01T00:00:00.123Z", "app-a1b2.1.xyz", 0.35);
        reading.memory = Memory {
            percentage: 0.03,
            used: 2.262,
            total: 7.654,
            used_unit: "MB".into(),
            total_unit: "GB".into(),
        };
        reading.network.input = 306.0;
        reading.network.input_unit = "B".into();
        reading.network.output_unit = "B".into();
        reading.block_io.read = 28.7;
        reading.block_io.read_unit = "kB".into();
        reading.block_io.write_unit = "B".into();
        save_container(&db, &reading).unwrap();
        let stored: String = db
            .query_row("SELECT metrics_json FROM container_metrics", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(
            stored,
            r#"{"timestamp":"2026-11-01T00:00:00.123Z","CPU":0.35,"Memory":{"percentage":0.03,"used":2.262,"total":7.654,"usedUnit":"MB","totalUnit":"GB"},"Network":{"input":306,"output":0,"inputUnit":"B","outputUnit":"B"},"BlockIO":{"read":28.7,"write":0,"readUnit":"kB","writeUnit":"B"},"Container":"7428f5a49039","ID":"7428f5a49039","Name":"app-a1b2.1.xyz"}"#
        );
    }

    #[test]
    fn stored_json_is_read_leniently() {
        let db = memory();
        db.execute(
            "INSERT INTO container_metrics (timestamp, container_id, container_name, metrics_json) \
             VALUES ('2026-11-01T00:00:00Z', 'x', 'app', ?)",
            [r#"{"timestamp":"2026-11-01T00:00:00Z","CPU":null,"Memory":{"used":1.5},"Extra":true,"Name":"app"}"#],
        )
        .unwrap();
        let readings = newest_containers(&db, "app", Some(50)).unwrap();
        assert_eq!(readings.len(), 1);
        assert_eq!(readings[0].memory.used, 1.5);
        assert_eq!(readings[0].cpu, 0.0);
        assert_eq!(
            crate::json::to_string(&readings[0]),
            r#"{"timestamp":"2026-11-01T00:00:00Z","CPU":0,"Memory":{"percentage":0,"used":1.5,"total":0,"usedUnit":"","totalUnit":""},"Network":{"input":0,"output":0,"inputUnit":"","outputUnit":""},"BlockIO":{"read":0,"write":0,"readUnit":"","writeUnit":""},"Container":"","ID":"","Name":"app"}"#
        );
    }

    #[test]
    fn retention_deletes_older_rows_of_both_tables() {
        let db = memory();
        // "…T00:00:00.5Z" would sort before the cutoff "…T00:00:00Z" as text.
        for at in ["2026-11-01T00:00:00Z", "2026-11-02T00:00:01.5Z"] {
            save_server(
                &db,
                &ServerReading {
                    timestamp: at.into(),
                    ..Default::default()
                },
            )
            .unwrap();
            save_container(&db, &container(at, "app", 1.0)).unwrap();
        }
        delete_before(&db, "2026-11-02T00:00:00Z").unwrap();
        let count = |table: &str| -> i64 {
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
        };
        assert_eq!(
            (count("server_metrics"), count("container_metrics")),
            (1, 1)
        );
    }
}
