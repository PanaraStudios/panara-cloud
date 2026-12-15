// Readings of a range summarised per step (README.md, `GET /metrics`, the
// numbered rules). Rows are read in time order and only the open bucket is
// held, whatever the range holds.

use crate::clock::{Moment, SECOND, span_seconds};
use rusqlite::Connection;
use serde::Serialize;

pub const MAX_BUCKETS: i128 = 2000;

#[derive(Debug, PartialEq)]
pub enum RangeError {
    Order,
    Step,
    TooMany,
}

impl RangeError {
    pub fn message(&self) -> &'static str {
        match self {
            RangeError::Order => "from must be before to",
            RangeError::Step => "step must be at least one second",
            RangeError::TooMany => "the range holds too many buckets of this step",
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Range(RangeError),
    Sql(rusqlite::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Sql(e)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Stat {
    pub avg: f64,
    pub min: f64,
    pub max: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    pub start: f64,
    pub first: f64,
    pub last: f64,
    pub count: u64,
    pub cpu: Stat,
    pub cpu_max_at: f64,
    pub mem_used: Stat,
    pub disk_used: Stat,
    pub network_in: Option<Stat>,
    pub network_out: Option<Stat>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Latest {
    pub timestamp: String,
    pub cpu: f64,
    pub cpu_cores: i64,
    pub mem_used: f64,
    #[serde(rename = "memUsedGB")]
    pub mem_used_gb: f64,
    pub mem_total: f64,
    pub disk_used: f64,
    pub total_disk: f64,
    pub network_in: Option<f64>,
    pub network_out: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Summary {
    pub from: f64,
    pub to: f64,
    pub step: f64,
    pub buckets: Vec<Bucket>,
    pub latest: Option<Latest>,
}

#[derive(Default)]
struct Running {
    sum: f64,
    min: f64,
    max: f64,
    count: u64,
}

impl Running {
    fn add(&mut self, value: f64) {
        if self.count == 0 || value < self.min {
            self.min = value;
        }
        if self.count == 0 || value > self.max {
            self.max = value;
        }
        self.sum += value;
        self.count += 1;
    }

    fn stat(&self, decimals: i32) -> Stat {
        Stat {
            avg: round(self.sum / self.count as f64, decimals),
            min: round(self.min, decimals),
            max: round(self.max, decimals),
        }
    }

    fn stat_if_any(&self, decimals: i32) -> Option<Stat> {
        (self.count > 0).then(|| self.stat(decimals))
    }
}

fn round(value: f64, decimals: i32) -> f64 {
    let scale = 10f64.powi(decimals);
    (value * scale).round() / scale
}

/// Megabytes per second between two readings of the counters (megabytes
/// since boot); a counter that went down started over and counts as zero.
fn rate(now: f64, before: f64, nanos: i128) -> f64 {
    ((now - before) / span_seconds(nanos)).max(0.0)
}

struct Open {
    index: i128,
    bucket: Bucket,
    cpu: Running,
    mem: Running,
    disk: Running,
    net_in: Running,
    net_out: Running,
    cpu_max_at: Moment,
}

impl Open {
    fn close(self) -> Bucket {
        Bucket {
            cpu: self.cpu.stat(2),
            cpu_max_at: self.cpu_max_at.seconds(),
            mem_used: self.mem.stat(2),
            disk_used: self.disk.stat(2),
            network_in: self.net_in.stat_if_any(5),
            network_out: self.net_out.stat_if_any(5),
            ..self.bucket
        }
    }
}

pub fn summarise(db: &Connection, from: Moment, to: Moment, step: i128) -> Result<Summary, Error> {
    if from >= to {
        return Err(Error::Range(RangeError::Order));
    }
    if step < SECOND {
        return Err(Error::Range(RangeError::Step));
    }
    if (to.0 - from.0 + step - 1) / step > MAX_BUCKETS {
        return Err(Error::Range(RangeError::TooMany));
    }

    let lower = from.second_prefix();
    let mut previous: Option<(Moment, f64, f64)> = db
        .query_row(
            "SELECT timestamp, network_in, network_out FROM server_metrics \
             WHERE timestamp < ? ORDER BY timestamp DESC LIMIT 1",
            [&lower],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, f64>(1)?,
                    row.get::<_, f64>(2)?,
                ))
            },
        )
        .ok()
        .and_then(|(at, net_in, net_out)| Some((Moment::parse_rfc3339(&at)?, net_in, net_out)));

    let mut statement = db.prepare_cached(
        "SELECT timestamp, cpu, mem_used, disk_used, network_in, network_out FROM server_metrics \
         WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp ASC",
    )?;
    let mut rows = statement.query([&lower, &to.plus(SECOND).second_prefix()])?;

    let mut buckets = Vec::new();
    let mut open: Option<Open> = None;
    while let Some(row) = rows.next()? {
        let timestamp: String = row.get(0)?;
        let (cpu, mem, disk): (f64, f64, f64) = (row.get(1)?, row.get(2)?, row.get(3)?);
        let (net_in, net_out): (f64, f64) = (row.get(4)?, row.get(5)?);
        let Some(at) = Moment::parse_rfc3339(&timestamp) else {
            continue;
        };
        if at >= to {
            break;
        }
        let rates = previous.and_then(|(before, in_before, out_before)| {
            let elapsed = at.0 - before.0;
            (elapsed > 0).then(|| {
                (
                    rate(net_in, in_before, elapsed),
                    rate(net_out, out_before, elapsed),
                )
            })
        });
        previous = Some((at, net_in, net_out));
        if at < from {
            continue;
        }

        let index = (at.0 - from.0) / step;
        if open.as_ref().is_none_or(|o| o.index != index) {
            buckets.extend(open.take().map(Open::close));
            open = Some(Open {
                index,
                bucket: Bucket {
                    start: from.plus(index * step).seconds(),
                    first: at.seconds(),
                    last: 0.0,
                    count: 0,
                    cpu: Stat {
                        avg: 0.0,
                        min: 0.0,
                        max: 0.0,
                    },
                    cpu_max_at: 0.0,
                    mem_used: Stat {
                        avg: 0.0,
                        min: 0.0,
                        max: 0.0,
                    },
                    disk_used: Stat {
                        avg: 0.0,
                        min: 0.0,
                        max: 0.0,
                    },
                    network_in: None,
                    network_out: None,
                },
                cpu: Running::default(),
                mem: Running::default(),
                disk: Running::default(),
                net_in: Running::default(),
                net_out: Running::default(),
                cpu_max_at: at,
            });
        }
        let o = open.as_mut().expect("a bucket is open");
        o.bucket.last = at.seconds();
        o.bucket.count += 1;
        if o.cpu.count == 0 || cpu > o.cpu.max {
            o.cpu_max_at = at;
        }
        o.cpu.add(cpu);
        o.mem.add(mem);
        o.disk.add(disk);
        if let Some((rate_in, rate_out)) = rates {
            o.net_in.add(rate_in);
            o.net_out.add(rate_out);
        }
    }
    buckets.extend(open.map(Open::close));

    Ok(Summary {
        from: from.seconds(),
        to: to.seconds(),
        step: span_seconds(step),
        buckets,
        latest: latest(db)?,
    })
}

fn latest(db: &Connection) -> rusqlite::Result<Option<Latest>> {
    let mut statement = db.prepare_cached(
        "SELECT timestamp, cpu, cpu_cores, mem_used, mem_used_gb, mem_total, disk_used, total_disk, \
         network_in, network_out FROM server_metrics ORDER BY timestamp DESC LIMIT 2",
    )?;
    let mut rows = statement.query([])?;
    let mut newest: Option<(Latest, Moment, f64, f64)> = None;
    while let Some(row) = rows.next()? {
        let reading = Latest {
            timestamp: row.get(0)?,
            cpu: row.get(1)?,
            cpu_cores: row.get(2)?,
            mem_used: row.get(3)?,
            mem_used_gb: row.get(4)?,
            mem_total: row.get(5)?,
            disk_used: row.get(6)?,
            total_disk: row.get(7)?,
            network_in: None,
            network_out: None,
        };
        let (net_in, net_out): (f64, f64) = (row.get(8)?, row.get(9)?);
        let at = Moment::parse_rfc3339(&reading.timestamp);
        match newest.as_mut() {
            None => {
                let Some(at) = at else { return Ok(None) };
                let rounded = Latest {
                    cpu: round(reading.cpu, 2),
                    mem_used: round(reading.mem_used, 2),
                    mem_used_gb: round(reading.mem_used_gb, 2),
                    mem_total: round(reading.mem_total, 2),
                    disk_used: round(reading.disk_used, 2),
                    total_disk: round(reading.total_disk, 2),
                    ..reading
                };
                newest = Some((rounded, at, net_in, net_out));
            }
            Some((latest, latest_at, latest_in, latest_out)) => {
                if let Some(at) = at
                    && latest_at.0 - at.0 > 0
                {
                    let elapsed = latest_at.0 - at.0;
                    latest.network_in = Some(round(rate(*latest_in, net_in, elapsed), 5));
                    latest.network_out = Some(round(rate(*latest_out, net_out, elapsed), 5));
                }
            }
        }
    }
    Ok(newest.map(|(latest, ..)| latest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{self, ServerReading};

    const MINUTE: i128 = 60 * SECOND;
    const HOUR: i128 = 60 * MINUTE;
    const MS: i128 = SECOND / 1000;

    fn day() -> Moment {
        Moment::parse_rfc3339("2026-11-01T00:00:00Z").unwrap()
    }

    fn at(offset: i128) -> Moment {
        day().plus(offset)
    }

    #[derive(Default, Clone, Copy)]
    struct R {
        at: i128,
        cpu: f64,
        mem: f64,
        disk: f64,
        net_in: f64,
        net_out: f64,
    }

    fn db_with(readings: &[R]) -> Connection {
        let db = store::memory();
        for r in readings {
            store::save_server(
                &db,
                &ServerReading {
                    timestamp: at(r.at).rfc3339(),
                    cpu: r.cpu,
                    cpu_cores: 4,
                    mem_used: r.mem,
                    mem_used_gb: r.mem * 0.16,
                    mem_total: 16.0,
                    disk_used: r.disk,
                    total_disk: 100.0,
                    network_in: r.net_in,
                    network_out: r.net_out,
                    ..Default::default()
                },
            )
            .unwrap();
        }
        db
    }

    fn buckets(db: &Connection, from: Moment, to: Moment, step: i128) -> Vec<Bucket> {
        summarise(db, from, to, step).unwrap().buckets
    }

    fn stat(avg: f64, min: f64, max: f64) -> Stat {
        Stat { avg, min, max }
    }

    #[test]
    fn average_minimum_and_maximum() {
        let db = db_with(&[
            R {
                at: 10 * SECOND,
                cpu: 10.0,
                mem: 40.0,
                disk: 50.0,
                ..R::default()
            },
            R {
                at: 70 * SECOND,
                cpu: 30.0,
                mem: 42.0,
                disk: 50.0,
                ..R::default()
            },
            R {
                at: 130 * SECOND,
                cpu: 80.0,
                mem: 47.0,
                disk: 51.0,
                ..R::default()
            },
            R {
                at: 310 * SECOND,
                cpu: 5.0,
                mem: 30.0,
                disk: 51.0,
                ..R::default()
            },
        ]);
        let got = buckets(&db, at(0), at(10 * MINUTE), 5 * MINUTE);
        assert_eq!(got.len(), 2);
        let first = &got[0];
        assert_eq!((first.start, first.count), (at(0).seconds(), 3));
        assert_eq!(
            (first.first, first.last),
            (at(10 * SECOND).seconds(), at(130 * SECOND).seconds())
        );
        assert_eq!(first.cpu, stat(40.0, 10.0, 80.0));
        assert_eq!(first.cpu_max_at, at(130 * SECOND).seconds());
        assert_eq!(first.mem_used, stat(43.0, 40.0, 47.0));
        assert_eq!(first.disk_used, stat(50.33, 50.0, 51.0));
        assert_eq!(
            (got[1].start, got[1].count, got[1].cpu.avg),
            (at(5 * MINUTE).seconds(), 1, 5.0)
        );
    }

    #[test]
    fn boundaries() {
        let db = db_with(&[
            R {
                at: -MS,
                cpu: 1.0,
                ..R::default()
            },
            // Sorts before "…T00:00:00Z" as text although it is later.
            R {
                at: 500 * MS,
                cpu: 2.0,
                ..R::default()
            },
            R {
                at: MINUTE,
                cpu: 3.0,
                ..R::default()
            },
            R {
                at: 2 * MINUTE - MS,
                cpu: 4.0,
                ..R::default()
            },
            R {
                at: 2 * MINUTE,
                cpu: 5.0,
                ..R::default()
            },
        ]);
        let got = buckets(&db, at(0), at(2 * MINUTE), MINUTE);
        assert_eq!(got.len(), 2, "{got:?}");
        // from is inclusive, a bucket edge belongs to the later bucket, to is
        // exclusive.
        assert_eq!((got[0].count, got[0].cpu.avg), (1, 2.0));
        assert_eq!(
            (got[1].count, got[1].cpu.min, got[1].cpu.max),
            (2, 3.0, 4.0)
        );

        let exact = db_with(&[
            R {
                at: 0,
                cpu: 7.0,
                ..R::default()
            },
            R {
                at: MINUTE,
                cpu: 8.0,
                ..R::default()
            },
        ]);
        let got = buckets(&exact, at(0), at(MINUTE), MINUTE);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].count, got[0].cpu.avg), (1, 7.0));

        let fractional = buckets(&db, at(600 * MS), at(MINUTE + MS), HOUR);
        assert_eq!(fractional.len(), 1);
        assert_eq!((fractional[0].count, fractional[0].cpu.avg), (1, 3.0));
    }

    #[test]
    fn gaps_are_absent_not_zero() {
        let db = db_with(&[
            R {
                at: 30 * SECOND,
                cpu: 20.0,
                ..R::default()
            },
            R {
                at: 3 * HOUR + 30 * SECOND,
                cpu: 60.0,
                ..R::default()
            },
        ]);
        let result = summarise(&db, at(0), at(4 * HOUR), HOUR).unwrap();
        assert_eq!(result.buckets.len(), 2);
        assert_eq!(result.buckets[0].start, at(0).seconds());
        assert_eq!(result.buckets[1].start, at(3 * HOUR).seconds());
        assert_eq!(
            result.buckets[1].first - result.buckets[0].last,
            3.0 * 3600.0
        );
        assert!(!crate::json::to_string(&result).contains(r#""count":0"#));
    }

    #[test]
    fn empty_range_and_empty_database() {
        let db = db_with(&[R {
            at: HOUR,
            cpu: 33.0,
            mem: 50.0,
            disk: 60.0,
            ..R::default()
        }]);
        let result = summarise(&db, at(2 * HOUR), at(3 * HOUR), MINUTE).unwrap();
        assert!(crate::json::to_string(&result).contains(r#""buckets":[]"#));
        let latest = result.latest.unwrap();
        assert_eq!((latest.cpu, latest.cpu_cores), (33.0, 4));
        assert_eq!(latest.network_in, None);

        let empty = summarise(&store::memory(), at(0), at(HOUR), MINUTE).unwrap();
        assert!(empty.buckets.is_empty());
        assert_eq!(empty.latest, None);
        assert!(crate::json::to_string(&empty).ends_with(r#""buckets":[],"latest":null}"#));
    }

    #[test]
    fn step_larger_than_range() {
        let db = db_with(&[
            R {
                at: MINUTE,
                cpu: 10.0,
                ..R::default()
            },
            R {
                at: 50 * MINUTE,
                cpu: 30.0,
                ..R::default()
            },
            R {
                at: 61 * MINUTE,
                cpu: 90.0,
                ..R::default()
            },
        ]);
        let got = buckets(&db, at(0), at(HOUR), 24 * HOUR);
        assert_eq!(got.len(), 1);
        assert_eq!(
            (got[0].start, got[0].count, got[0].cpu.max),
            (at(0).seconds(), 2, 30.0)
        );
    }

    #[test]
    fn network_rates() {
        let db = db_with(&[
            // Before the range: only what the first rate is measured from.
            R {
                at: -60 * SECOND,
                net_in: 100.0,
                net_out: 10.0,
                ..R::default()
            },
            R {
                at: 0,
                net_in: 160.0,
                net_out: 16.0,
                ..R::default()
            },
            R {
                at: 60 * SECOND,
                net_in: 760.0,
                net_out: 16.0,
                ..R::default()
            },
            // The counters started over (a reboot): no negative rate.
            R {
                at: 120 * SECOND,
                net_in: 5.0,
                net_out: 1.0,
                ..R::default()
            },
            R {
                at: 180 * SECOND,
                net_in: 65.0,
                net_out: 31.0,
                ..R::default()
            },
        ]);
        let result = summarise(&db, at(0), at(4 * MINUTE), 2 * MINUTE).unwrap();
        let got = &result.buckets;
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].network_in, Some(stat(5.5, 1.0, 10.0)));
        assert_eq!(got[0].network_out, Some(stat(0.05, 0.0, 0.1)));
        assert_eq!(got[1].network_in, Some(stat(0.5, 0.0, 1.0)));
        let latest = result.latest.unwrap();
        assert_eq!(
            (latest.network_in, latest.network_out),
            (Some(1.0), Some(0.5))
        );

        let alone = db_with(&[R {
            at: 0,
            net_in: 50.0,
            ..R::default()
        }]);
        let got = buckets(&alone, at(0), at(MINUTE), MINUTE);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].network_in, got[0].network_out), (None, None));
        assert!(
            crate::json::to_string(&got[0]).ends_with(r#""networkIn":null,"networkOut":null}"#)
        );
    }

    #[test]
    fn newest_bucket_matches_the_full_range() {
        let readings: Vec<R> = (0..600)
            .map(|i| R {
                // 137 ms past the minute: no reading falls exactly on a second.
                at: i * MINUTE + 137 * MS,
                cpu: (i % 97) as f64,
                net_in: (i * 3) as f64,
                ..R::default()
            })
            .collect();
        let db = db_with(&readings);
        let to = at(600 * MINUTE);
        let full = buckets(&db, at(0), to, 30 * MINUTE);
        let tail = buckets(&db, at(570 * MINUTE), to, 30 * MINUTE);
        assert_eq!((full.len(), tail.len()), (20, 1));
        assert_eq!(
            crate::json::to_string(&full[19]),
            crate::json::to_string(&tail[0])
        );
    }

    #[test]
    fn instants_not_zones_decide() {
        let db = db_with(&[
            R {
                at: 23 * HOUR + 30 * MINUTE,
                cpu: 10.0,
                ..R::default()
            },
            R {
                at: 24 * HOUR + 30 * MINUTE,
                cpu: 20.0,
                ..R::default()
            },
            R {
                at: 25 * HOUR + 30 * MINUTE,
                cpu: 30.0,
                ..R::default()
            },
        ]);
        let answers: Vec<String> = [
            ("2026-11-01T22:00:00Z", "2026-11-02T02:00:00Z"),
            ("2026-11-02T03:30:00+05:30", "2026-11-02T07:30:00+05:30"),
            ("2026-11-01T18:30:00-03:30", "2026-11-01T22:30:00-03:30"),
            ("2026-11-02T12:00:00+14:00", "2026-11-02T16:00:00+14:00"),
        ]
        .iter()
        .map(|(from, to)| {
            let from = Moment::parse_rfc3339(from).unwrap();
            let to = Moment::parse_rfc3339(to).unwrap();
            crate::json::to_string(&summarise(&db, from, to, 2 * HOUR).unwrap())
        })
        .collect();
        assert!(answers.iter().all(|a| *a == answers[0]), "{answers:#?}");
        let result = summarise(&db, at(22 * HOUR), at(26 * HOUR), 2 * HOUR).unwrap();
        assert_eq!(result.buckets.len(), 2);
        assert_eq!(result.buckets[0].start, at(22 * HOUR).seconds());
        assert_eq!((result.buckets[0].count, result.buckets[1].count), (1, 2));
    }

    #[test]
    fn range_and_step_are_checked() {
        let db = store::memory();
        let cases = [
            (at(HOUR), at(HOUR), MINUTE, RangeError::Order),
            (at(HOUR), at(0), MINUTE, RangeError::Order),
            (at(0), at(HOUR), 0, RangeError::Step),
            (at(0), at(HOUR), 500 * MS, RangeError::Step),
            (at(0), at(30 * 24 * HOUR), MINUTE, RangeError::TooMany),
            (
                at(0),
                at(MAX_BUCKETS * MINUTE + SECOND),
                MINUTE,
                RangeError::TooMany,
            ),
        ];
        for (from, to, step, want) in cases {
            match summarise(&db, from, to, step) {
                Err(Error::Range(got)) => assert_eq!(got, want),
                other => panic!("{from:?}..{to:?} step {step}: {other:?}"),
            }
        }
        assert!(summarise(&db, at(0), at(MAX_BUCKETS * MINUTE), MINUTE).is_ok());
    }

    #[test]
    fn thirty_days_of_minutes() {
        let mut db = store::memory();
        const MINUTES: i128 = 30 * 24 * 60;
        let tx = db.transaction().unwrap();
        {
            let mut insert = tx
                .prepare(
                    "INSERT INTO server_metrics (timestamp, cpu, cpu_cores, mem_used, mem_used_gb, \
                     mem_total, disk_used, total_disk, network_in, network_out) \
                     VALUES (?, ?, 4, 50, 8, 16, 40, 100, ?, ?)",
                )
                .unwrap();
            for i in 0..MINUTES {
                let stamp = at(i * MINUTE + 250 * MS).rfc3339();
                insert
                    .execute(rusqlite::params![
                        stamp,
                        (i % 100) as f64,
                        i as f64,
                        i as f64 / 2.0
                    ])
                    .unwrap();
            }
        }
        tx.commit().unwrap();
        let result = summarise(&db, at(0), at(30 * 24 * HOUR), 2 * HOUR).unwrap();
        assert_eq!(result.buckets.len(), 360);
        assert!(result.buckets.iter().all(|b| b.count == 120));
        let total: u64 = result.buckets.iter().map(|b| b.count).sum();
        assert_eq!(i128::from(total), MINUTES);
        let rate = result.buckets[359].network_in.unwrap();
        assert_eq!((rate.max, rate.min), (0.01667, 0.01667));
    }
}
