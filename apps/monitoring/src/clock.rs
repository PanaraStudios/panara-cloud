// Instants as nanoseconds since the Unix epoch, UTC, wide enough for any
// date a request can name. Stored timestamps are RFC 3339 text, so this also
// formats and parses that text exactly as the database has always held it.

use std::time::{SystemTime, UNIX_EPOCH};

pub const SECOND: i128 = 1_000_000_000;
const DAY: i128 = 86_400 * SECOND;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Moment(pub i128);

impl Moment {
    pub fn now() -> Self {
        let since = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Moment(since.as_nanos() as i128)
    }

    pub fn from_unix_seconds(seconds: f64) -> Self {
        let whole = seconds.trunc();
        let fraction = seconds - whole;
        Moment(whole as i128 * SECOND + (fraction * 1e9).round() as i128)
    }

    /// Unix seconds as a float, from the 64-bit nanosecond count.
    pub fn seconds(self) -> f64 {
        self.0 as i64 as f64 / 1e9
    }

    pub fn plus(self, nanos: i128) -> Self {
        Moment(self.0 + nanos)
    }

    pub fn rfc3339(self) -> String {
        let (days, nanos) = (self.0.div_euclid(DAY), self.0.rem_euclid(DAY));
        let (year, month, day) = civil_from_days(days as i64);
        let secs = nanos / SECOND;
        let fraction = nanos % SECOND;
        let mut text = format!(
            "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}",
            secs / 3600,
            secs / 60 % 60,
            secs % 60
        );
        if fraction != 0 {
            let digits = format!("{fraction:09}");
            text.push('.');
            text.push_str(digits.trim_end_matches('0'));
        }
        text.push('Z');
        text
    }

    /// The instant's second, `YYYY-MM-DDTHH:MM:SS`: sorts as text before every
    /// stored timestamp of that second and after every earlier one.
    pub fn second_prefix(self) -> String {
        let mut text = Moment(self.0.div_euclid(SECOND) * SECOND).rfc3339();
        text.truncate(19);
        text
    }

    /// RFC 3339 with an optional fraction (`.` or `,`, any number of digits,
    /// nanoseconds kept) and `Z` or a `±hh:mm` offset.
    pub fn parse_rfc3339(text: &str) -> Option<Self> {
        let b = text.as_bytes();
        if b.len() < 19
            || b[4] != b'-'
            || b[7] != b'-'
            || b[10] != b'T'
            || b[13] != b':'
            || b[16] != b':'
        {
            return None;
        }
        let year = number(&b[0..4], 0, 9999)?;
        let month = number(&b[5..7], 1, 12)?;
        let day = number(&b[8..10], 1, days_in_month(year, month))?;
        let hour = number(&b[11..13], 0, 23)?;
        let minute = number(&b[14..16], 0, 59)?;
        let second = number(&b[17..19], 0, 59)?;
        let mut rest = &b[19..];
        let mut nanos: i128 = 0;
        if rest.len() >= 2 && (rest[0] == b'.' || rest[0] == b',') && rest[1].is_ascii_digit() {
            let digits = rest[1..].iter().take_while(|c| c.is_ascii_digit()).count();
            let mut scale = SECOND;
            for &c in &rest[1..1 + digits.min(9)] {
                scale /= 10;
                nanos += i128::from(c - b'0') * scale;
            }
            rest = &rest[1 + digits..];
        }
        let offset = match rest {
            b"Z" => 0,
            [sign @ (b'+' | b'-'), h1, h2, b':', m1, m2] => {
                let hours = number(&[*h1, *h2], 0, 23)?;
                let minutes = number(&[*m1, *m2], 0, 59)?;
                let offset = (hours * 60 + minutes) * 60;
                if *sign == b'-' { -offset } else { offset }
            }
            _ => return None,
        };
        let days = days_from_civil(year, month, day);
        let secs = i128::from(days) * 86_400 + i128::from(hour * 3600 + minute * 60 + second)
            - i128::from(offset);
        Some(Moment(secs * SECOND + nanos))
    }
}

/// Seconds of a span as a float: whole seconds plus the remainder, the way a
/// rate has always been divided.
pub fn span_seconds(nanos: i128) -> f64 {
    let nanos = nanos as i64;
    (nanos / 1_000_000_000) as f64 + (nanos % 1_000_000_000) as f64 / 1e9
}

fn number(digits: &[u8], min: i64, max: i64) -> Option<i64> {
    let mut value = 0i64;
    for &c in digits {
        if !c.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(c - b'0');
    }
    (min..=max).contains(&value).then_some(value)
}

fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if is_leap(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// Days since 1970-01-01 of a proleptic Gregorian date, and back
// (H. Hinnant's algorithms).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> Moment {
        Moment::parse_rfc3339(text).unwrap()
    }

    #[test]
    fn formats_like_stored_timestamps() {
        assert_eq!(Moment(0).rfc3339(), "1970-01-01T00:00:00Z");
        let day = at("2026-11-01T00:00:00Z");
        assert_eq!(day.0, 1_793_491_200 * SECOND);
        assert_eq!(day.plus(500_000_000).rfc3339(), "2026-11-01T00:00:00.5Z");
        assert_eq!(
            day.plus(123_456_789).rfc3339(),
            "2026-11-01T00:00:00.123456789Z"
        );
        assert_eq!(day.plus(-1_000_000).rfc3339(), "2026-10-31T23:59:59.999Z");
        assert_eq!(
            at("2024-02-29T23:59:59.000000001Z").rfc3339(),
            "2024-02-29T23:59:59.000000001Z"
        );
        assert_eq!(day.plus(-1).second_prefix(), "2026-10-31T23:59:59");
        assert_eq!(day.plus(999_999_999).second_prefix(), "2026-11-01T00:00:00");
    }

    #[test]
    fn parses_rfc3339() {
        let day = at("2026-11-01T00:00:00Z");
        assert_eq!(at("2026-11-01T05:30:00+05:30"), day);
        assert_eq!(at("2026-10-31T20:30:00-03:30"), day);
        assert_eq!(at("2026-11-01T00:00:00,25Z"), day.plus(250_000_000));
        assert_eq!(
            at("2026-11-01T00:00:00.1234567891234Z"),
            day.plus(123_456_789)
        );
        for bad in [
            "2026-11-01 00:00:00Z",
            "2026-11-01T00:00:00",
            "2026-11-01t00:00:00Z",
            "2026-11-01T00:00:00z",
            "2026-02-29T00:00:00Z",
            "2026-11-01T24:00:00Z",
            "2026-11-01T00:00:00.Z",
            "2026-11-01T00:00:00+0530",
            "yesterday",
            "",
        ] {
            assert_eq!(Moment::parse_rfc3339(bad), None, "{bad}");
        }
    }

    #[test]
    fn unix_seconds() {
        assert_eq!(Moment::from_unix_seconds(1.5).0, 1_500_000_000);
        assert_eq!(Moment::from_unix_seconds(-1.5).0, -1_500_000_000);
        assert_eq!(Moment(1_500_000_000).seconds(), 1.5);
        assert_eq!(span_seconds(60 * SECOND + 1), 60.000000001);
    }
}
