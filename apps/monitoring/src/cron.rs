// The retention job's schedule: five-field cron expressions and the common
// `@daily`-style names, in UTC (README.md, Database, Retention).

use crate::clock::{Moment, SECOND, civil_from_days};

const MINUTE: i128 = 60 * SECOND;
const DAY: i128 = 24 * 60 * MINUTE;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Field {
    bits: u64,
    star: bool,
}

impl Field {
    fn all(min: u32, max: u32) -> Self {
        Field {
            bits: bits(min, max, 1),
            star: true,
        }
    }

    fn only(value: u32) -> Self {
        Field {
            bits: 1 << value,
            star: false,
        }
    }

    fn has(&self, value: i64) -> bool {
        (0..64).contains(&value) && self.bits & (1 << value) != 0
    }
}

#[derive(Debug, PartialEq)]
pub struct Schedule {
    minute: Field,
    hour: Field,
    day: Field,
    month: Field,
    weekday: Field,
}

fn bits(min: u32, max: u32, step: u32) -> u64 {
    (min..=max)
        .step_by(step as usize)
        .fold(0, |acc, v| acc | 1 << v)
}

struct Bounds {
    min: u32,
    max: u32,
    names: &'static [&'static str],
}

const MINUTES: Bounds = Bounds {
    min: 0,
    max: 59,
    names: &[],
};
const HOURS: Bounds = Bounds {
    min: 0,
    max: 23,
    names: &[],
};
const DAYS: Bounds = Bounds {
    min: 1,
    max: 31,
    names: &[],
};
const MONTHS: Bounds = Bounds {
    min: 1,
    max: 12,
    names: &[
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ],
};
const WEEKDAYS: Bounds = Bounds {
    min: 0,
    max: 6,
    names: &["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
};

fn number(text: &str, bounds: &Bounds) -> Result<u32, String> {
    let lower = text.to_ascii_lowercase();
    if let Some(index) = bounds.names.iter().position(|n| *n == lower) {
        return Ok(index as u32 + bounds.min);
    }
    let value: i64 = text
        .parse()
        .map_err(|_| format!("failed to parse int from {text}"))?;
    u32::try_from(value).map_err(|_| format!("negative number ({value}) not allowed: {text}"))
}

fn range(expr: &str, b: &Bounds) -> Result<Field, String> {
    let parts: Vec<&str> = expr.split('/').collect();
    let ends: Vec<&str> = parts[0].split('-').collect();
    let (mut start, mut end, mut star) = (b.min, b.max, true);
    if ends[0] != "*" && ends[0] != "?" {
        star = false;
        start = number(ends[0], b)?;
        end = match ends.len() {
            1 => start,
            2 => number(ends[1], b)?,
            _ => return Err(format!("too many hyphens: {expr}")),
        };
    }
    let step = match parts.len() {
        1 => 1,
        2 => {
            let step = number(parts[1], &Bounds { names: &[], ..*b })?;
            // "N/step" runs from N to the end.
            if ends.len() == 1 {
                end = b.max;
            }
            if step > 1 {
                star = false;
            }
            step
        }
        _ => return Err(format!("too many slashes: {expr}")),
    };
    if start < b.min {
        return Err(format!(
            "beginning of range ({start}) below minimum ({}): {expr}",
            b.min
        ));
    }
    if end > b.max {
        return Err(format!(
            "end of range ({end}) above maximum ({}): {expr}",
            b.max
        ));
    }
    if start > end {
        return Err(format!(
            "beginning of range ({start}) beyond end of range ({end}): {expr}"
        ));
    }
    if step == 0 {
        return Err(format!("step of range should be a positive number: {expr}"));
    }
    Ok(Field {
        bits: bits(start, end, step),
        star,
    })
}

fn field(text: &str, b: &Bounds) -> Result<Field, String> {
    let mut out = Field {
        bits: 0,
        star: false,
    };
    for expr in text.split(',').filter(|e| !e.is_empty()) {
        let f = range(expr, b)?;
        out.bits |= f.bits;
        out.star |= f.star;
    }
    Ok(out)
}

impl Schedule {
    pub fn parse(spec: &str) -> Result<Self, String> {
        if spec.is_empty() {
            return Err("empty spec string".into());
        }
        if spec.starts_with("TZ=") || spec.starts_with("CRON_TZ=") {
            return Err("time zones are not supported: schedules run in UTC".into());
        }
        if spec.starts_with('@') {
            let all = |b: &Bounds| Field::all(b.min, b.max);
            let (minute, hour) = (Field::only(0), Field::only(0));
            let schedule = |hour, day, month, weekday| Schedule {
                minute,
                hour,
                day,
                month,
                weekday,
            };
            return match spec {
                "@yearly" | "@annually" => Ok(schedule(
                    hour,
                    Field::only(1),
                    Field::only(1),
                    all(&WEEKDAYS),
                )),
                "@monthly" => Ok(schedule(hour, Field::only(1), all(&MONTHS), all(&WEEKDAYS))),
                "@weekly" => Ok(schedule(hour, all(&DAYS), all(&MONTHS), Field::only(0))),
                "@daily" | "@midnight" => {
                    Ok(schedule(hour, all(&DAYS), all(&MONTHS), all(&WEEKDAYS)))
                }
                "@hourly" => Ok(schedule(
                    all(&HOURS),
                    all(&DAYS),
                    all(&MONTHS),
                    all(&WEEKDAYS),
                )),
                _ => Err(format!("unrecognized descriptor: {spec}")),
            };
        }
        let fields: Vec<&str> = spec.split_whitespace().collect();
        if fields.len() != 5 {
            return Err(format!(
                "expected exactly 5 fields, found {}: {spec}",
                fields.len()
            ));
        }
        Ok(Schedule {
            minute: field(fields[0], &MINUTES)?,
            hour: field(fields[1], &HOURS)?,
            day: field(fields[2], &DAYS)?,
            month: field(fields[3], &MONTHS)?,
            weekday: field(fields[4], &WEEKDAYS)?,
        })
    }

    fn day_matches(&self, days: i64) -> bool {
        let (_, _, day) = civil_from_days(days);
        let weekday = (days + 4).rem_euclid(7);
        let (in_month, in_week) = (self.day.has(day), self.weekday.has(weekday));
        if self.day.star || self.weekday.star {
            in_month && in_week
        } else {
            in_month || in_week
        }
    }

    /// The first whole minute after `after` that the schedule names, within
    /// five years.
    pub fn next(&self, after: Moment) -> Option<Moment> {
        let mut t = after.0.div_euclid(MINUTE) * MINUTE + MINUTE;
        let limit = after.0 + 5 * 366 * DAY;
        while t <= limit {
            let days = t.div_euclid(DAY) as i64;
            let (_, month, _) = civil_from_days(days);
            if !self.month.has(month) || !self.day_matches(days) {
                t = (days as i128 + 1) * DAY;
                continue;
            }
            let minutes = t.rem_euclid(DAY) / MINUTE;
            let (hour, minute) = ((minutes / 60) as i64, (minutes % 60) as i64);
            if !self.hour.has(hour) {
                t = t.div_euclid(60 * MINUTE) * 60 * MINUTE + 60 * MINUTE;
                continue;
            }
            if self.minute.has(minute) {
                return Some(Moment(t));
            }
            t += MINUTE;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Moment {
        Moment::parse_rfc3339(text).unwrap()
    }

    fn next(spec: &str, after: &str) -> Option<String> {
        Schedule::parse(spec)
            .unwrap()
            .next(at(after))
            .map(Moment::rfc3339)
    }

    #[test]
    fn daily_at_midnight() {
        assert_eq!(
            next("0 0 * * *", "2026-11-01T10:00:00Z").unwrap(),
            "2026-11-02T00:00:00Z"
        );
        assert_eq!(
            next("0 0 * * *", "2026-11-01T00:00:00Z").unwrap(),
            "2026-11-02T00:00:00Z"
        );
        assert_eq!(
            next("0 0 * * *", "2026-10-31T23:59:59.9Z").unwrap(),
            "2026-11-01T00:00:00Z"
        );
        assert_eq!(
            next("@daily", "2026-11-01T10:00:00Z").unwrap(),
            "2026-11-02T00:00:00Z"
        );
    }

    #[test]
    fn steps_ranges_and_lists() {
        assert_eq!(
            next("*/15 * * * *", "2026-11-01T10:07:00Z").unwrap(),
            "2026-11-01T10:15:00Z"
        );
        assert_eq!(
            next("5/20 * * * *", "2026-11-01T10:30:00Z").unwrap(),
            "2026-11-01T10:45:00Z"
        );
        assert_eq!(
            next("0 9-17/4 * * *", "2026-11-01T14:00:00Z").unwrap(),
            "2026-11-01T17:00:00Z"
        );
        assert_eq!(
            next("30 2,14 * * *", "2026-11-01T03:00:00Z").unwrap(),
            "2026-11-01T14:30:00Z"
        );
        assert_eq!(
            next("0 0 1 jan *", "2026-11-01T00:00:00Z").unwrap(),
            "2027-01-01T00:00:00Z"
        );
        assert_eq!(
            next("0 0 29 2 *", "2026-11-01T00:00:00Z").unwrap(),
            "2028-02-29T00:00:00Z"
        );
        assert_eq!(next("0 0 30 2 *", "2026-11-01T00:00:00Z"), None);
    }

    #[test]
    fn day_of_month_or_weekday() {
        // 2026-11-01 is a Sunday.
        assert_eq!(
            next("0 0 * * 1", "2026-11-01T00:00:00Z").unwrap(),
            "2026-11-02T00:00:00Z"
        );
        assert_eq!(
            next("0 0 * * MON", "2026-11-01T00:00:00Z").unwrap(),
            "2026-11-02T00:00:00Z"
        );
        // Both restricted: either matches.
        assert_eq!(
            next("0 0 15 * 5", "2026-11-01T00:00:00Z").unwrap(),
            "2026-11-06T00:00:00Z"
        );
        // A stepped star is not a star.
        assert_eq!(
            next("0 0 */10 * 5", "2026-11-01T00:00:00Z").unwrap(),
            "2026-11-06T00:00:00Z"
        );
        assert_eq!(
            next("@weekly", "2026-11-02T00:00:00Z").unwrap(),
            "2026-11-08T00:00:00Z"
        );
    }

    #[test]
    fn invalid_schedules() {
        for bad in [
            "",
            "0 0 * *",
            "0 0 * * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * * 13 *",
            "* * * * 7",
            "*/0 * * * *",
            "5-1 * * * *",
            "1-2-3 * * * *",
            "1/2/3 * * * *",
            "-1 * * * *",
            "x * * * *",
            "@every 1h",
            "@often",
            "TZ=UTC 0 0 * * *",
        ] {
            assert!(Schedule::parse(bad).is_err(), "{bad:?}");
        }
        assert!(Schedule::parse("*-5 ?,,1 * * *").is_ok());
    }
}
