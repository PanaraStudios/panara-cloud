// Container readings (README.md, Sampling, Containers): which containers
// count, the text `docker stats` would show for a sample, and the numbers
// read back from that text, which is what readings have always stored.

use crate::clock::Moment;
use crate::engine::{Engine, Stats};
use crate::gotext::{fixed2, general, number_or_zero, trim_end_any, trim_start_any};
use crate::store::{BlockIo, ContainerReading, Memory, Network};
use std::collections::HashSet;

pub struct Rules {
    pub include: Vec<String>,
    pub exclude: Vec<String>,
}

impl Rules {
    pub fn keeps(&self, name: &str) -> bool {
        if self.exclude.iter().any(|e| name.contains(e.as_str())) {
            return false;
        }
        self.include.is_empty() || self.include.iter().any(|i| name.contains(i.as_str()))
    }
}

/// A container's service: its name cut at the last `-` (`app-a1b2-web-1` is
/// `app-a1b2-web`, a task `app-a1b2.1.x9` is `app`).
pub fn service(name: &str) -> &str {
    let name = name.strip_prefix('/').unwrap_or(name);
    name.rsplit_once('-').map_or(name, |(service, _)| service)
}

#[derive(Debug, PartialEq)]
pub struct Text {
    pub name: String,
    pub id: String,
    pub cpu_perc: String,
    pub mem_perc: String,
    pub mem_usage: String,
    pub net_io: String,
    pub block_io: String,
}

const BINARY: [&str; 9] = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB", "ZiB", "YiB"];
const DECIMAL: [&str; 9] = ["B", "kB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];

fn size(mut value: f64, base: f64, units: &[&str; 9], precision: usize) -> String {
    let mut unit = 0;
    while value >= base && unit < units.len() - 1 {
        value /= base;
        unit += 1;
    }
    format!("{}{}", general(value, precision), units[unit])
}

fn cpu_percent(s: &Stats) -> f64 {
    let cpu_delta =
        s.cpu_stats.cpu_usage.total_usage as f64 - s.precpu_stats.cpu_usage.total_usage as f64;
    let system_delta = s.cpu_stats.system_cpu_usage as f64 - s.precpu_stats.system_cpu_usage as f64;
    let mut cpus = f64::from(s.cpu_stats.online_cpus);
    if cpus == 0.0 {
        cpus = s
            .cpu_stats
            .cpu_usage
            .percpu_usage
            .as_ref()
            .map_or(0, Vec::len) as f64;
    }
    if system_delta > 0.0 && cpu_delta > 0.0 {
        cpu_delta / system_delta * cpus * 100.0
    } else {
        0.0
    }
}

/// Usage without the page cache that could be dropped.
fn memory_used(s: &Stats) -> f64 {
    let usage = s.memory_stats.usage;
    let stat = |key: &str| {
        s.memory_stats
            .stats
            .as_ref()
            .and_then(|m| m.get(key))
            .copied()
    };
    if let Some(inactive) = stat("total_inactive_file")
        && inactive < usage
    {
        return (usage - inactive) as f64;
    }
    let inactive = stat("inactive_file").unwrap_or(0);
    if inactive < usage {
        (usage - inactive) as f64
    } else {
        usage as f64
    }
}

pub fn render(s: &Stats) -> Text {
    let used = memory_used(s);
    let limit = s.memory_stats.limit as f64;
    let mem_percent = if limit != 0.0 {
        used / limit * 100.0
    } else {
        0.0
    };
    let (mut rx, mut tx) = (0.0, 0.0);
    for network in s.networks.iter().flat_map(|n| n.values()) {
        rx += network.rx_bytes as f64;
        tx += network.tx_bytes as f64;
    }
    let (mut read, mut write) = (0u64, 0u64);
    for entry in s.blkio_stats.io_service_bytes_recursive.iter().flatten() {
        match entry.op.as_bytes().first() {
            Some(b'r' | b'R') => read = read.wrapping_add(entry.value),
            Some(b'w' | b'W') => write = write.wrapping_add(entry.value),
            _ => {}
        }
    }
    Text {
        name: if s.name.len() > 1 {
            s.name[1..].to_string()
        } else {
            "--".into()
        },
        id: s.id.chars().take(12).collect(),
        cpu_perc: format!("{}%", fixed2(cpu_percent(s))),
        mem_perc: format!("{}%", fixed2(mem_percent)),
        mem_usage: format!(
            "{} / {}",
            size(used, 1024.0, &BINARY, 4),
            size(limit, 1024.0, &BINARY, 4)
        ),
        net_io: format!(
            "{} / {}",
            size(rx, 1000.0, &DECIMAL, 3),
            size(tx, 1000.0, &DECIMAL, 3)
        ),
        block_io: format!(
            "{} / {}",
            size(read as f64, 1000.0, &DECIMAL, 3),
            size(write as f64, 1000.0, &DECIMAL, 3)
        ),
    }
}

const DIGITS: &str = "0123456789.";

/// A `<used> / <total>` pair: each side's number with `suffixes` cut off
/// its end, and its unit with the digits cut off its start.
fn pair(text: &str, suffixes: &str) -> Option<[(f64, String); 2]> {
    let (left, right) = text.split_once(" / ")?;
    if right.contains(" / ") {
        return None;
    }
    let side = |part: &str| {
        part.split_whitespace()
            .next()
            .map_or((0.0, String::new()), |word| {
                (
                    number_or_zero(trim_end_any(word, suffixes)),
                    trim_start_any(word, DIGITS).to_string(),
                )
            })
    };
    Some([side(left), side(right)])
}

fn short_memory_unit(unit: String) -> String {
    match unit.as_str() {
        "MiB" => "MB".into(),
        "GiB" => "GB".into(),
        _ => unit,
    }
}

pub fn reading(text: &Text, timestamp: String) -> ContainerReading {
    let percent = |t: &str| number_or_zero(t.strip_suffix('%').unwrap_or(t));
    let mut memory = Memory {
        percentage: percent(&text.mem_perc),
        ..Memory::default()
    };
    if let Some([(used, used_unit), (total, total_unit)]) = pair(&text.mem_usage, "MiBGiB") {
        memory.used = used;
        memory.used_unit = short_memory_unit(used_unit);
        memory.total = total;
        memory.total_unit = short_memory_unit(total_unit);
    }
    let mut network = Network::default();
    if let Some([(input, input_unit), (output, output_unit)]) = pair(&text.net_io, "kMGTB") {
        network = Network {
            input,
            output,
            input_unit,
            output_unit,
        };
    }
    let mut block_io = BlockIo::default();
    if let Some([(read, read_unit), (write, write_unit)]) = pair(&text.block_io, "kMGTB") {
        block_io = BlockIo {
            read,
            write,
            read_unit,
            write_unit,
        };
    }
    ContainerReading {
        timestamp,
        cpu: percent(&text.cpu_perc),
        memory,
        network,
        block_io,
        container: text.id.clone(),
        id: text.id.clone(),
        name: text.name.clone(),
    }
}

/// One round: the readings to store, in the Engine's order, at most one per
/// service. Containers whose names cannot match are not sampled at all.
pub async fn round(engine: &Engine, rules: &Rules) -> Result<Vec<ContainerReading>, String> {
    let listed = engine.running().await.map_err(|e| e.to_string())?;
    let candidates: Vec<String> = listed
        .into_iter()
        .filter(|c| {
            c.names
                .iter()
                .flatten()
                .any(|n| rules.keeps(n.strip_prefix('/').unwrap_or(n)))
        })
        .map(|c| c.id.chars().take(12).collect())
        .collect();
    let requests: Vec<_> = candidates
        .into_iter()
        .map(|id| {
            let engine = engine.clone();
            tokio::spawn(async move { engine.stats(&id).await })
        })
        .collect();
    let mut seen = HashSet::new();
    let mut readings = Vec::new();
    for request in requests {
        let Ok(Ok(stats)) = request.await else {
            continue;
        };
        let text = render(&stats);
        if !rules.keeps(&text.name) || !seen.insert(service(&text.name).to_string()) {
            continue;
        }
        readings.push(reading(&text, Moment::now().rfc3339()));
    }
    Ok(readings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{BlkioEntry, BlkioStats, CpuStats, CpuUsage, MemoryStats, NetworkStats};
    use std::collections::HashMap;

    fn rules(include: &[&str], exclude: &[&str]) -> Rules {
        Rules {
            include: include.iter().map(|s| s.to_string()).collect(),
            exclude: exclude.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn include_and_exclude_are_substrings() {
        let r = rules(&["app-a1b2"], &["app-a1b2-db"]);
        assert!(r.keeps("app-a1b2.1.xyz"));
        assert!(r.keeps("x-app-a1b2-web-1"));
        assert!(!r.keeps("app-a1b2-db-1"));
        assert!(!r.keeps("other"));
        assert!(rules(&[], &["x"]).keeps("anything"));
    }

    #[test]
    fn services() {
        assert_eq!(service("/app-a1b2-web-1"), "app-a1b2-web");
        assert_eq!(service("app-a1b2.1.x9"), "app");
        assert_eq!(service("plain"), "plain");
        assert_eq!(service("-x"), "");
    }

    fn sample() -> Stats {
        Stats {
            name: "/app-a1b2.1.xyz".into(),
            id: "7428f5a490391234567890".into(),
            cpu_stats: CpuStats {
                cpu_usage: CpuUsage {
                    total_usage: 3_000_000_000,
                    percpu_usage: None,
                },
                system_cpu_usage: 100_000_000_000,
                online_cpus: 4,
            },
            precpu_stats: CpuStats {
                cpu_usage: CpuUsage {
                    total_usage: 2_000_000_000,
                    percpu_usage: None,
                },
                system_cpu_usage: 96_000_000_000,
                online_cpus: 4,
            },
            memory_stats: MemoryStats {
                usage: 2_500_000,
                limit: 8_218_378_240,
                stats: Some(HashMap::from([("inactive_file".to_string(), 128_000)])),
            },
            networks: Some(HashMap::from([
                (
                    "eth0".to_string(),
                    NetworkStats {
                        rx_bytes: 300,
                        tx_bytes: 0,
                    },
                ),
                (
                    "eth1".to_string(),
                    NetworkStats {
                        rx_bytes: 6,
                        tx_bytes: 0,
                    },
                ),
            ])),
            blkio_stats: BlkioStats {
                io_service_bytes_recursive: Some(vec![
                    BlkioEntry {
                        op: "read".into(),
                        value: 28_700,
                    },
                    BlkioEntry {
                        op: "Write".into(),
                        value: 999_600,
                    },
                    BlkioEntry {
                        op: "total".into(),
                        value: 1,
                    },
                ]),
            },
        }
    }

    #[test]
    fn text_as_docker_stats_shows_it() {
        let text = render(&sample());
        assert_eq!(
            text,
            Text {
                name: "app-a1b2.1.xyz".into(),
                id: "7428f5a49039".into(),
                cpu_perc: "100.00%".into(),
                mem_perc: "0.03%".into(),
                mem_usage: "2.262MiB / 7.654GiB".into(),
                net_io: "306B / 0B".into(),
                block_io: "28.7kB / 1e+03kB".into(),
            }
        );
    }

    #[test]
    fn cgroup_v1_memory_and_missing_values() {
        let mut s = sample();
        s.memory_stats.stats = Some(HashMap::from([
            ("total_inactive_file".to_string(), 500_000),
            ("inactive_file".to_string(), 1),
        ]));
        assert_eq!(render(&s).mem_usage, "1.907MiB / 7.654GiB");
        let empty = render(&Stats::default());
        assert_eq!(empty.name, "--");
        assert_eq!(empty.cpu_perc, "0.00%");
        assert_eq!(empty.mem_usage, "0B / 0B");
    }

    #[test]
    fn readings_keep_the_text_quirks() {
        let text = Text {
            name: "app".into(),
            id: "7428f5a49039".into(),
            cpu_perc: "83.76%".into(),
            mem_perc: "0.03%".into(),
            mem_usage: "512KiB / 7.654GiB".into(),
            net_io: "306B / 1.5MB".into(),
            block_io: "28.7kB / 1e+03kB".into(),
        };
        let r = reading(&text, "2026-11-01T00:00:00Z".into());
        assert_eq!(r.cpu, 83.76);
        assert_eq!(
            r.memory,
            Memory {
                percentage: 0.03,
                used: 0.0,
                total: 7.654,
                used_unit: "KiB".into(),
                total_unit: "GB".into()
            }
        );
        assert_eq!((r.network.input, r.network.output), (306.0, 1.5));
        assert_eq!(
            (
                r.network.input_unit.as_str(),
                r.network.output_unit.as_str()
            ),
            ("B", "MB")
        );
        assert_eq!((r.block_io.read, r.block_io.write), (28.7, 1000.0));
        assert_eq!(r.block_io.write_unit, "e+03kB");
        assert_eq!(
            (r.container.as_str(), r.id.as_str()),
            ("7428f5a49039", "7428f5a49039")
        );

        let dashes = reading(
            &Text {
                name: "--".into(),
                id: String::new(),
                cpu_perc: "--".into(),
                mem_perc: "--".into(),
                mem_usage: "-- / --".into(),
                net_io: "--".into(),
                block_io: "--".into(),
            },
            String::new(),
        );
        assert_eq!(dashes.memory.used_unit, "--");
        assert_eq!(dashes.network.input_unit, "");
    }
}
