//! Traffic-aware journey times. A delay changes a journey time only when it
//! is official, verified, current and applies to a drive. Overlapping delays
//! for one journey are not added together: the largest applies. Nothing is
//! cached, so a delay stops applying the moment it expires.

use crate::json::{field, js_len, obj, Value};

/// Most journeys and delays one call may carry.
pub const MAX_JOURNEYS: usize = 1024;
pub const MAX_DELAYS: usize = 4096;
/// The longest delay accepted, in minutes.
pub const MAX_DELAY_MINUTES: f64 = 600.;
const MAX_TIME: f64 = 9_007_199_254_740_991.;

/// A baseline journey time.
#[derive(Debug, Clone, PartialEq)]
pub struct Journey {
    pub id: String,
    pub minutes: f64,
    /// Only drives are adjusted; walks, cycles and public transport keep their times.
    pub drive: bool,
}

/// A reported delay to one journey, valid from `from` until `until` (ms).
#[derive(Debug, Clone, PartialEq)]
pub struct Delay {
    pub journey: String,
    pub minutes: f64,
    pub official: bool,
    pub verified: bool,
    pub from: f64,
    pub until: f64,
    pub reason: String,
}

/// A journey time as it stands at the given moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Adjusted {
    pub id: String,
    pub minutes: f64,
    pub baseline: f64,
    pub delay: f64,
    /// Whether a current delay applies; hosts label the time as live.
    pub live: bool,
    pub reason: String,
}

fn id(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::str).filter(|s| !s.is_empty() && js_len(s) <= 64).map(str::to_string)
}

fn time(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::num).filter(|t| t.fract() == 0. && t.abs() <= MAX_TIME)
}

/// Read `{journeys: [{id, minutes, mode}], delays: [{journey, minutes, source, verified, from, until, reason}]}`.
pub fn read(data: &Value) -> Result<(Vec<Journey>, Vec<Delay>), &'static str> {
    let fail = "Invalid journeys or delays";
    let journeys = field(data, "journeys").and_then(Value::arr).filter(|j| j.len() <= MAX_JOURNEYS).ok_or(fail)?;
    let delays = match field(data, "delays") {
        None => &[][..],
        Some(v) => v.arr().filter(|d| d.len() <= MAX_DELAYS).ok_or(fail)?,
    };
    let mut out = Vec::with_capacity(journeys.len());
    for j in journeys {
        let id = id(j.get("id")).ok_or(fail)?;
        let minutes = j.get("minutes").and_then(Value::num).filter(|m| m.is_finite() && *m >= 0.).ok_or(fail)?;
        let mode = j.get("mode").and_then(Value::str).filter(|m| ["drive", "walk", "cycle", "transit"].contains(m)).ok_or(fail)?;
        if out.iter().any(|o: &Journey| o.id == id) {
            return Err("Journey ids must be unique");
        }
        out.push(Journey { id, minutes, drive: mode == "drive" });
    }
    let mut read = Vec::with_capacity(delays.len());
    for d in delays {
        let journey = id(d.get("journey")).ok_or(fail)?;
        if !out.iter().any(|j| j.id == journey) {
            return Err("A delay names an unknown journey");
        }
        let minutes = d.get("minutes").and_then(Value::num).filter(|m| m.is_finite() && *m > 0. && *m <= MAX_DELAY_MINUTES).ok_or(fail)?;
        let source = d.get("source").and_then(Value::str).filter(|s| *s == "official" || *s == "community").ok_or(fail)?;
        let verified = d.get("verified").and_then(Value::bool).ok_or(fail)?;
        let (from, until) = (time(d.get("from")).ok_or(fail)?, time(d.get("until")).ok_or(fail)?);
        if until <= from {
            return Err(fail);
        }
        let reason = d.get("reason").and_then(Value::str).filter(|r| js_len(r) <= 200).ok_or(fail)?;
        read.push(Delay { journey, minutes, official: source == "official", verified, from, until, reason: reason.to_string() });
    }
    Ok((out, read))
}

/// Journey times at `now_ms`, and the next moment they will change.
pub fn adjust(journeys: &[Journey], delays: &[Delay], now_ms: f64) -> Result<(Vec<Adjusted>, Option<f64>), &'static str> {
    if !now_ms.is_finite() {
        return Err("The time must be finite");
    }
    let mut next: Option<f64> = None;
    let adjusted = journeys
        .iter()
        .map(|j| {
            let mut best: Option<&Delay> = None;
            for d in delays.iter().filter(|d| d.journey == j.id && j.drive && d.official && d.verified) {
                for moment in [d.from, d.until] {
                    if moment > now_ms {
                        next = Some(next.map_or(moment, |n| n.min(moment)));
                    }
                }
                if d.from <= now_ms && now_ms < d.until && best.is_none_or(|b| d.minutes > b.minutes) {
                    best = Some(d);
                }
            }
            let delay = best.map_or(0., |d| d.minutes);
            Adjusted {
                id: j.id.clone(),
                minutes: j.minutes + delay,
                baseline: j.minutes,
                delay,
                live: best.is_some(),
                reason: best.map(|d| d.reason.clone()).unwrap_or_default(),
            }
        })
        .collect();
    Ok((adjusted, next))
}

/// The adjusted times as JSON, in the order given, with the moment they were
/// judged at so every comparison made from them shares one time basis.
pub fn adjusted_json(adjusted: &[Adjusted], next: Option<f64>, now_ms: f64) -> Value {
    obj(vec![
        ("at", Some(Value::Num(now_ms))),
        (
            "journeys",
            Some(Value::Arr(
                adjusted
                    .iter()
                    .map(|a| {
                        obj(vec![
                            ("id", Some(Value::Str(a.id.clone()))),
                            ("minutes", Some(Value::Num(a.minutes))),
                            ("baseline", Some(Value::Num(a.baseline))),
                            ("delay", Some(Value::Num(a.delay))),
                            ("live", Some(Value::Bool(a.live))),
                            ("reason", a.live.then(|| Value::Str(a.reason.clone()))),
                        ])
                    })
                    .collect(),
            )),
        ),
        ("nextChange", next.map(Value::Num)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{parse, write};

    fn run(input: &Value, now: f64) -> Result<(Vec<Adjusted>, Option<f64>), &'static str> {
        let (journeys, delays) = read(input)?;
        adjust(&journeys, &delays, now)
    }

    #[test]
    fn shared_delay_vectors() {
        let file = parse(include_bytes!("../../delay-vectors.json")).unwrap();
        let cases = file.get("cases").and_then(Value::arr).unwrap();
        assert!(cases.len() >= 20);
        for c in cases {
            let name = c.get("name").and_then(Value::str).unwrap();
            let now = c.get("now").and_then(Value::num).unwrap();
            let expect = c.get("expect").unwrap();
            match (run(c.get("input").unwrap(), now), expect.get("error").and_then(Value::str)) {
                (Err(got), Some(want)) => assert_eq!(got, want, "{name}"),
                (Ok(_), Some(want)) => panic!("{name}: accepted, expected {want}"),
                (Err(got), None) => panic!("{name}: refused with {got}"),
                (Ok((adjusted, next)), None) => {
                    let minutes: Vec<f64> = expect.get("minutes").and_then(Value::arr).unwrap().iter().map(|m| m.num().unwrap()).collect();
                    let live: Vec<bool> = expect.get("live").and_then(Value::arr).unwrap().iter().map(|l| l.bool().unwrap()).collect();
                    assert_eq!(adjusted.iter().map(|a| a.minutes).collect::<Vec<_>>(), minutes, "{name}");
                    assert_eq!(adjusted.iter().map(|a| a.live).collect::<Vec<_>>(), live, "{name}");
                    assert_eq!(next, expect.get("nextChange").and_then(Value::num), "{name}");
                    let reasons = expect.get("reasons").unwrap();
                    for a in &adjusted {
                        assert_eq!(a.live.then_some(a.reason.as_str()), reasons.get(&a.id).and_then(Value::str), "{name}: {}", a.id);
                        assert_eq!(a.baseline + a.delay, a.minutes, "{name}");
                    }
                }
            }
        }
    }

    #[test]
    fn limits_and_the_clock() {
        let many = |n: usize| {
            let items: Vec<String> = (0..n).map(|i| format!(r#"{{"id":"j{i}","minutes":1,"mode":"drive"}}"#)).collect();
            parse(format!(r#"{{"journeys":[{}]}}"#, items.join(",")).as_bytes()).unwrap()
        };
        assert!(run(&many(MAX_JOURNEYS), 0.).is_ok());
        assert!(run(&many(MAX_JOURNEYS + 1), 0.).is_err());
        let input = many(1);
        assert!(run(&input, f64::NAN).is_err());
        assert!(run(&input, f64::INFINITY).is_err());
        let (adjusted, next) = run(&input, 5.).unwrap();
        let out = write(&adjusted_json(&adjusted, next, 5.));
        assert_eq!(out, r#"{"at":5,"journeys":[{"id":"j0","minutes":1,"baseline":1,"delay":0,"live":false}]}"#);
    }
}
