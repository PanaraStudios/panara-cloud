// Number text in the forms Go's fmt and strconv produce and accept. Stored
// container readings were parsed back from such text, so writing new ones
// the same way keeps every quirk of the old values (see README.md,
// Containers).

fn special(value: f64) -> Option<String> {
    if value.is_nan() {
        Some("NaN".into())
    } else if value.is_infinite() {
        Some(if value > 0.0 { "+Inf" } else { "-Inf" }.into())
    } else {
        None
    }
}

/// `%.2f`
pub fn fixed2(value: f64) -> String {
    special(value).unwrap_or_else(|| format!("{value:.2}"))
}

/// `%.<precision>g`: that many significant digits at most, trailing zeros
/// dropped, the exponent form (`1e+03`) once the exponent reaches the
/// precision or falls below -4.
pub fn general(value: f64, precision: usize) -> String {
    if let Some(text) = special(value) {
        return text;
    }
    let precision = precision.max(1);
    let sign = if value.is_sign_negative() { "-" } else { "" };
    if value == 0.0 {
        return format!("{sign}0");
    }
    let scientific = format!("{:.*e}", precision - 1, value.abs());
    let (mantissa, exponent) = scientific.split_once('e').expect("{:e} has an exponent");
    let exponent: i64 = exponent.parse().expect("{:e} exponent is an integer");
    let mut digits: Vec<u8> = mantissa.bytes().filter(u8::is_ascii_digit).collect();
    while digits.len() > 1 && digits.last() == Some(&b'0') {
        digits.pop();
    }
    let count = digits.len() as i64;
    let point = exponent + 1;
    let mut limit = precision as i64;
    if limit > count && count >= point {
        limit = count;
    }
    let mut out = String::from(sign);
    if exponent < -4 || exponent >= limit {
        out.push(digits[0] as char);
        if digits.len() > 1 {
            out.push('.');
            out.extend(digits[1..].iter().map(|&d| d as char));
        }
        let exponent_sign = if exponent < 0 { '-' } else { '+' };
        out.push_str(&format!("e{exponent_sign}{:02}", exponent.abs()));
        return out;
    }
    let decimals = if precision as i64 > point {
        (count - point).max(0)
    } else {
        0
    };
    let digit = |i: i64| -> char {
        if i >= 0 && i < count {
            digits[i as usize] as char
        } else {
            '0'
        }
    };
    if point <= 0 {
        out.push('0');
    } else {
        out.extend((0..point).map(digit));
    }
    if decimals > 0 {
        out.push('.');
        out.extend((point..point + decimals).map(digit));
    }
    out
}

/// `strconv.ParseFloat` for the text this program writes; anything that
/// does not parse is 0, as the readings always treated it.
pub fn number_or_zero(text: &str) -> f64 {
    text.parse().unwrap_or(0.0)
}

pub fn trim_end_any<'a>(text: &'a str, set: &str) -> &'a str {
    text.trim_end_matches(|c| set.contains(c))
}

pub fn trim_start_any<'a>(text: &'a str, set: &str) -> &'a str {
    text.trim_start_matches(|c| set.contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn general_matches_go() {
        let cases = [
            (2.262, 4, "2.262"),
            (2.2625, 4, "2.263"),
            (7.654321, 4, "7.654"),
            (1023.99, 4, "1024"),
            (1000.0, 4, "1000"),
            (100.0, 3, "100"),
            (306.0, 3, "306"),
            (28.7, 3, "28.7"),
            (28.75, 3, "28.8"),
            (999.4, 3, "999"),
            (999.5, 3, "1e+03"),
            (999.9, 3, "1e+03"),
            (1.0, 3, "1"),
            (2.5, 4, "2.5"),
            (0.5, 3, "0.5"),
            (0.001234, 3, "0.00123"),
            (0.00001234, 3, "1.23e-05"),
            (0.0, 4, "0"),
            (12345.0, 4, "1.234e+04"),
            (12355.0, 4, "1.236e+04"),
        ];
        for (value, precision, want) in cases {
            assert_eq!(general(value, precision), want, "%.{precision}g of {value}");
        }
    }

    #[test]
    fn fixed() {
        assert_eq!(fixed2(118.0), "118.00");
        assert_eq!(fixed2(0.125), "0.12");
        assert_eq!(fixed2(0.375), "0.38");
        assert_eq!(fixed2(f64::NAN), "NaN");
        assert_eq!(fixed2(f64::INFINITY), "+Inf");
    }

    #[test]
    fn parsing() {
        assert_eq!(number_or_zero("1e+03"), 1000.0);
        assert_eq!(number_or_zero("--"), 0.0);
        assert_eq!(number_or_zero("2.262K"), 0.0);
        assert_eq!(trim_end_any("2.262MiB", "MiBGiB"), "2.262");
        assert_eq!(trim_start_any("2.262MiB", "0123456789."), "MiB");
        assert_eq!(trim_start_any("1e+03kB", "0123456789."), "e+03kB");
    }
}
