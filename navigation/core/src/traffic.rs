//! Official traffic snapshots. Ported from docs/traffic-data.js, which remains
//! the oracle. Kept separate from routing so it can move into Traffic Kit.

use crate::json::{field, js_len, js_trim, obj, Value};
use forgesworn_map::track::Track;

/// A Traffic Wales snapshot expires twenty minutes after its oldest feed.
pub const WALES_LIFETIME_MS: f64 = 20. * 60000.;
/// Reports further than this from a drive are not shown against it.
pub const NEAR_METRES: f64 = 500.;

/// One mapped report.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub lat: f64,
    pub lon: f64,
    pub kind: String,
    pub title: String,
    pub times: String,
}

/// A complete, current snapshot.
#[derive(Debug, Clone)]
pub struct Bulletin {
    pub as_of: f64,
    pub credit: String,
    pub reports: Vec<Report>,
}

fn wales_credit(credit: &str) -> bool {
    credit
        .strip_prefix("Traffic Wales © Crown copyright ")
        .is_some_and(|year| year.len() == 4 && year.bytes().all(|b| b.is_ascii_digit()))
}

/// Reject a whole expired or incomplete snapshot. An empty feed can be genuine.
pub fn parse_wales(data: &Value, now_ms: f64) -> Result<Bulletin, &'static str> {
    let fail = "No current bulletin";
    let as_of = field(data, "asOf").and_then(Value::num).ok_or(fail)?;
    let credit = field(data, "credit").and_then(Value::str).ok_or(fail)?;
    let reports = field(data, "reports").and_then(Value::arr).ok_or(fail)?;
    if field(data, "version").and_then(Value::num) != Some(1.)
        || as_of.fract() != 0.
        || as_of.abs() > 9_007_199_254_740_991.
        || as_of > now_ms + 120000.
        || now_ms - as_of >= WALES_LIFETIME_MS
        || !wales_credit(credit)
        || reports.len() > 1000
    {
        return Err(fail);
    }
    let reports = reports
        .iter()
        .map(|r| {
            let lat = r.get("lat").and_then(Value::num).filter(|v| (51. ..=54.).contains(v));
            let lon = r.get("lon").and_then(Value::num).filter(|v| (-6. ..=-2.).contains(v));
            let kind = r.get("kind").and_then(Value::str).filter(|k| *k == "event" || *k == "works");
            let title = r.get("title").and_then(Value::str).filter(|t| !js_trim(t).is_empty() && js_len(t) <= 500);
            let times = r.get("times").and_then(Value::str).filter(|t| js_len(t) <= 40);
            match (lat, lon, kind, title, times) {
                (Some(lat), Some(lon), Some(kind), Some(title), Some(times)) => Ok(Report {
                    lat,
                    lon,
                    kind: kind.to_string(),
                    title: title.to_string(),
                    times: times.to_string(),
                }),
                _ => Err(fail),
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Bulletin { as_of, credit: credit.to_string(), reports })
}

/// A report matched to a route.
#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub report: usize,
    pub metres: f64,
    pub offset: f64,
}

/// Order nearby reports by progress along the drive. A nearby report is
/// advisory: it never closes a road or changes a journey time.
pub fn alerts_near(track: &Track, reports: &[Report]) -> Vec<Alert> {
    let mut hits: Vec<Alert> = reports
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let pos = track.locate([r.lat, r.lon], None, 0.).ok()?;
            (pos.offset_metres <= NEAR_METRES).then_some(Alert { report: i, metres: pos.metres, offset: pos.offset_metres })
        })
        .collect();
    hits.sort_by(|a, b| a.metres.total_cmp(&b.metres));
    hits
}

/// Serialise matched alerts with their report text.
pub fn alerts_json(bulletin: &Bulletin, alerts: &[Alert]) -> Value {
    Value::Arr(
        alerts
            .iter()
            .map(|a| {
                let r = &bulletin.reports[a.report];
                obj(vec![
                    ("metres", Some(Value::Num(a.metres))),
                    ("offset", Some(Value::Num(a.offset))),
                    ("kind", Some(Value::Str(r.kind.clone()))),
                    ("title", Some(Value::Str(r.title.clone()))),
                    ("times", Some(Value::Str(r.times.clone()))),
                    ("lat", Some(Value::Num(r.lat))),
                    ("lon", Some(Value::Num(r.lon))),
                ])
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    const NOW: f64 = 1_800_000_000_000.;

    fn bulletin(as_of: f64, extra: &str) -> Value {
        let text = format!(
            r#"{{"version":1,"asOf":{as_of},"credit":"Traffic Wales © Crown copyright 2026","source":"https://traffic.wales/rss","reports":[
            {{"lat":51.485,"lon":-3.1801,"kind":"works","title":"A4161 Newport Road: lane closed","times":""}},
            {{"lat":52.5,"lon":-3.5,"kind":"event","title":"A470 Rhayader: closed","times":"14/12/2026 10:00 – 14/12/2026 18:00"}}{extra}]}}"#
        );
        parse(text.as_bytes()).unwrap()
    }

    #[test]
    fn accepts_only_current_complete_snapshots() {
        assert_eq!(parse_wales(&bulletin(NOW - 60000., ""), NOW).unwrap().reports.len(), 2);
        assert!(parse_wales(&bulletin(NOW - WALES_LIFETIME_MS, ""), NOW).is_err());
        assert!(parse_wales(&bulletin(NOW + 120001., ""), NOW).is_err());
        assert!(parse_wales(&bulletin(NOW, r#",{"lat":55,"lon":-3,"kind":"works","title":"x","times":""}"#), NOW).is_err());
        assert!(parse_wales(&bulletin(NOW, r#",{"lat":52,"lon":-3,"kind":"rumour","title":"x","times":""}"#), NOW).is_err());
        let mut forged = bulletin(NOW, "");
        if let Value::Obj(fields) = &mut forged {
            fields[2].1 = Value::Str("Someone else".into());
        }
        assert!(parse_wales(&forged, NOW).is_err());
    }

    #[test]
    fn matches_reports_along_a_drive() {
        let track = Track::new(&[[51.48, -3.18], [51.49, -3.18]]).unwrap();
        let data = parse_wales(&bulletin(NOW, ""), NOW).unwrap();
        let alerts = alerts_near(&track, &data.reports);
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].report, 0);
        assert!((alerts[0].metres - 556.).abs() < 2., "{alerts:?}");
    }
}
