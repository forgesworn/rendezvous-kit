//! Official traffic snapshots. Ported from docs/traffic-data.js, which remains
//! the oracle. Kept separate from routing so it can move into Traffic Kit.

use crate::json::{field, js_len, js_trim, obj, Value};
use forgesworn_map::track::Track;

/// A Traffic Wales snapshot expires twenty minutes after its oldest feed.
pub const WALES_LIFETIME_MS: f64 = 20. * 60000.;
/// The Scottish register is exported daily; one missed day makes it stale.
pub const SCOTLAND_LIFETIME_MS: f64 = 30. * 3_600_000.;
/// Welsh trunk-road reports further than this from a drive are not shown against it.
pub const NEAR_METRES: f64 = 500.;
/// Scottish works are mapped on the street itself, so only works on or beside
/// the drive are shown. Side streets in a town would otherwise crowd it out.
pub const SCOTLAND_NEAR_METRES: f64 = 75.;
/// Scottish works with their own line or outline match within this distance
/// of it. The register's geometry converts to WGS84 within a few metres.
pub const GEOMETRY_METRES: f64 = 30.;
/// Most parts and points one report's geometry may carry.
pub const MAX_PARTS: usize = 16;
pub const MAX_POINTS: usize = 128;
/// Geometry is sampled at least this often when matched, up to
/// MAX_SAMPLES points a report. Longer geometry is sampled more coarsely;
/// a crossing is still found while the spacing stays within twice
/// GEOMETRY_METRES, that is for geometry up to 300 km long.
const SAMPLE_METRES: f64 = 10.;
const MAX_SAMPLES: f64 = 5000.;
const MAX_TIME: f64 = 9_007_199_254_740_991.;

/// Where a snapshot comes from. Each has its own freshness policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Wales,
    Scotland,
}

impl Source {
    pub fn from_code(code: u32) -> Option<Source> {
        match code {
            0 => Some(Source::Wales),
            1 => Some(Source::Scotland),
            _ => None,
        }
    }
    pub fn from_name(name: &str) -> Option<Source> {
        match name {
            "wales" => Some(Source::Wales),
            "scotland" => Some(Source::Scotland),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Source::Wales => "wales",
            Source::Scotland => "scotland",
        }
    }
    pub fn lifetime_ms(self) -> f64 {
        match self {
            Source::Wales => WALES_LIFETIME_MS,
            Source::Scotland => SCOTLAND_LIFETIME_MS,
        }
    }
    /// How close a report's own geometry must come to a route.
    pub fn geometry_metres(self) -> f64 {
        match self {
            Source::Wales => NEAR_METRES,
            Source::Scotland => GEOMETRY_METRES,
        }
    }
    /// How close a report's centre point must come to a route when it has
    /// no geometry of its own.
    pub fn near_metres(self) -> f64 {
        match self {
            Source::Wales => NEAR_METRES,
            Source::Scotland => SCOTLAND_NEAR_METRES,
        }
    }
    /// Whether a point lies in the area this source reports on. The outlines
    /// are coarse and generous; they only decide whether "no reports nearby"
    /// can be said of a route at all.
    pub fn covers(self, lat: f64, lon: f64) -> bool {
        let outline: &[[f64; 2]] = match self {
            Source::Wales => &WALES,
            Source::Scotland => &SCOTLAND,
        };
        inside(outline, lat, lon)
    }
    /// Parse a snapshot from this source as it stands at `now_ms`.
    pub fn parse(self, data: &Value, now_ms: f64) -> Result<Bulletin, &'static str> {
        match self {
            Source::Wales => parse_wales(data, now_ms),
            Source::Scotland => parse_scotland(data, now_ms),
        }
    }
}

/// Coarse outline of Wales, [lat, lon]. Along the English border it runs a
/// little inside Wales, so a route in England is never counted as covered;
/// a few Welsh border villages are left out instead.
const WALES: [[f64; 2]; 28] = [
    [53.45, -4.75], [53.45, -3.35], [53.30, -3.17], [53.20, -2.93], [53.00, -2.92], [52.95, -3.07],
    [52.80, -3.12], [52.66, -3.10], [52.56, -3.12], [52.45, -3.15], [52.34, -3.07], [52.27, -3.05],
    [52.15, -3.13], [52.08, -3.15], [51.95, -3.02], [51.88, -2.85], [51.81, -2.70], [51.75, -2.69],
    [51.70, -2.685], [51.64, -2.665], [51.58, -2.70], [51.45, -2.98], [51.36, -3.30], [51.52, -4.35],
    [51.57, -5.35], [52.02, -5.25], [52.50, -4.15], [52.78, -4.85],
];
/// Coarse outline of Scotland and its islands, [lat, lon], passing between
/// Kintyre and Rathlin so that no part of Ireland is inside.
const SCOTLAND: [[f64; 2]; 20] = [
    [54.55, -5.10], [54.93, -3.60], [54.97, -3.04], [55.05, -2.84], [55.17, -2.60], [55.30, -2.33],
    [55.45, -2.18], [55.65, -2.24], [55.82, -2.02], [56.10, -1.80], [57.70, -1.55], [58.70, -2.30],
    [59.40, -2.20], [60.00, -0.80], [61.00, -0.50], [61.00, -9.00], [56.70, -8.10], [55.45, -6.70],
    [55.33, -6.00], [55.00, -5.45],
];

/// The share of a path's length, 0 to 1, that lies in the source's area.
pub fn coverage(source: Source, path: &[[f64; 2]]) -> f64 {
    let (mut inside_m, mut total) = (0.0, 0.0);
    for pair in path.windows(2) {
        let ([a, b], [c, d]) = (pair[0], pair[1]);
        let metres = crate::distance(a, b, c, d);
        total += metres;
        if source.covers((a + c) / 2.0, (b + d) / 2.0) {
            inside_m += metres;
        }
    }
    if total > 0.0 {
        inside_m / total
    } else if path.first().is_some_and(|p| source.covers(p[0], p[1])) {
        1.0
    } else {
        0.0
    }
}

fn inside(outline: &[[f64; 2]], lat: f64, lon: f64) -> bool {
    let mut odd = false;
    let mut j = outline.len() - 1;
    for i in 0..outline.len() {
        let ([ya, xa], [yb, xb]) = (outline[i], outline[j]);
        if (ya > lat) != (yb > lat) && lon < (xb - xa) * (lat - ya) / (yb - ya) + xa {
            odd = !odd;
        }
        j = i;
    }
    odd
}

/// One mapped report.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub lat: f64,
    pub lon: f64,
    pub kind: String,
    pub title: String,
    /// The publisher's time window as text (Wales).
    pub times: String,
    /// Where on the street (Scotland).
    pub detail: String,
    /// `active` or `planned` (Scotland); empty for Wales.
    pub status: String,
    /// When the restriction applies (Scotland), in milliseconds.
    pub window: Option<(f64, f64)>,
    /// The works' own points, lines or rings as `[lat, lon]` parts (Scotland).
    /// Empty when the report has only its centre point.
    pub geometry: Vec<Vec<[f64; 2]>>,
    /// The furthest geometry point from the centre, in metres.
    pub reach: f64,
}

/// A complete, current snapshot.
#[derive(Debug, Clone)]
pub struct Bulletin {
    pub source: Source,
    pub as_of: f64,
    pub credit: String,
    pub reports: Vec<Report>,
    /// When the snapshot itself stops being usable.
    pub expires: f64,
    /// The next moment a report starts or ends, if before `expires`.
    pub next_change: Option<f64>,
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
        || !now_ms.is_finite()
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
                    detail: String::new(),
                    status: String::new(),
                    window: None,
                    geometry: Vec::new(),
                    reach: 0.,
                }),
                _ => Err(fail),
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Bulletin {
        source: Source::Wales,
        as_of,
        credit: credit.to_string(),
        reports,
        expires: as_of + WALES_LIFETIME_MS,
        next_change: None,
    })
}

fn time(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::num).filter(|t| t.fract() == 0. && t.abs() <= MAX_TIME)
}

/// Parts of `[lat, lon]` points inside the Scottish bounds: 1 to MAX_PARTS
/// parts, each with at least one point, MAX_POINTS in all.
fn read_geometry(value: &Value) -> Option<Vec<Vec<[f64; 2]>>> {
    let parts = value.arr().filter(|p| !p.is_empty() && p.len() <= MAX_PARTS)?;
    let mut total = 0;
    let mut out = Vec::with_capacity(parts.len());
    for part in parts {
        let points = part.arr().filter(|p| !p.is_empty())?;
        total += points.len();
        if total > MAX_POINTS {
            return None;
        }
        let mut read = Vec::with_capacity(points.len());
        for point in points {
            match point.arr() {
                Some([Value::Num(lat), Value::Num(lon)]) if (54.5..=61.).contains(lat) && (-9. ..=-0.5).contains(lon) => read.push([*lat, *lon]),
                _ => return None,
            }
        }
        out.push(read);
    }
    Some(out)
}

/// Reject a whole stale or damaged Scottish snapshot, then drop each report
/// that has ended or does not start within the snapshot's life. Completed
/// and cancelled works were removed when the snapshot was made.
pub fn parse_scotland(data: &Value, now_ms: f64) -> Result<Bulletin, &'static str> {
    let fail = "No current Scottish snapshot";
    let as_of = time(field(data, "asOf")).ok_or(fail)?;
    let credit = field(data, "credit").and_then(Value::str).ok_or(fail)?;
    let reports = field(data, "reports").and_then(Value::arr).ok_or(fail)?;
    if field(data, "version").and_then(Value::num) != Some(1.)
        || !now_ms.is_finite()
        || as_of > now_ms + 120000.
        || now_ms - as_of >= SCOTLAND_LIFETIME_MS
        || !credit.starts_with("Contains Scottish Road Works Register data")
        || js_len(credit) > 300
        || reports.len() > 15000
    {
        return Err(fail);
    }
    let expires = as_of + SCOTLAND_LIFETIME_MS;
    let mut next_change: Option<f64> = None;
    let mut kept = Vec::new();
    for r in reports {
        let lat = r.get("lat").and_then(Value::num).filter(|v| (54.5..=61.).contains(v));
        let lon = r.get("lon").and_then(Value::num).filter(|v| (-9. ..=-0.5).contains(v));
        let kind = r.get("kind").and_then(Value::str).filter(|k| *k == "closure" || *k == "works");
        let title = r.get("title").and_then(Value::str).filter(|t| !js_trim(t).is_empty() && js_len(t) <= 200);
        let status = r.get("status").and_then(Value::str).filter(|k| *k == "active" || *k == "planned");
        let detail = match r.get("detail") {
            None | Some(Value::Null) => Some(""),
            Some(v) => v.str().filter(|t| js_len(t) <= 160),
        };
        let (start, end) = (time(r.get("start")), time(r.get("end")));
        let geometry = match r.get("geometry") {
            None | Some(Value::Null) => Some(Vec::new()),
            Some(v) => read_geometry(v),
        };
        let (Some(lat), Some(lon), Some(kind), Some(title), Some(status), Some(detail), Some(start), Some(end), Some(geometry)) =
            (lat, lon, kind, title, status, detail, start, end, geometry)
        else {
            return Err(fail);
        };
        if end < start {
            return Err(fail);
        }
        // Ended works and works beyond this snapshot's life stay out of decisions.
        if end < now_ms || start > expires {
            continue;
        }
        for moment in [start, end] {
            if moment > now_ms && moment < expires {
                next_change = Some(next_change.map_or(moment, |n| n.min(moment)));
            }
        }
        kept.push(Report {
            lat,
            lon,
            kind: kind.to_string(),
            title: title.to_string(),
            times: String::new(),
            detail: detail.to_string(),
            status: status.to_string(),
            window: Some((start, end)),
            reach: geometry.iter().flatten().map(|p| crate::distance(lat, lon, p[0], p[1])).fold(0., f64::max),
            geometry,
        });
    }
    Ok(Bulletin { source: Source::Scotland, as_of, credit: credit.to_string(), reports: kept, expires, next_change })
}

/// A report matched to a route.
#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub report: usize,
    pub metres: f64,
    pub offset: f64,
    /// The report's point nearest the route: its centre, or the nearest
    /// point sampled on its own geometry. Pin the report here.
    pub at: [f64; 2],
}

/// Order nearby reports by progress along the drive. A nearby report is
/// advisory: it never closes a road or changes a journey time.
pub fn alerts_near(track: &Track, reports: &[Report]) -> Vec<Alert> {
    alerts_within(track, reports, NEAR_METRES)
}

/// Match every report in a snapshot to a route: by its own geometry within
/// the source's geometry distance when it has one, otherwise by its centre
/// point within the source's distance. Ordered by progress along the route.
pub fn alerts_on(track: &Track, bulletin: &Bulletin) -> Vec<Alert> {
    let (near, close) = (bulletin.source.near_metres(), bulletin.source.geometry_metres());
    let mut hits: Vec<Alert> = bulletin
        .reports
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let centre = track.locate([r.lat, r.lon], None, 0.).ok()?;
            if r.geometry.is_empty() {
                return (centre.offset_metres <= near).then_some(Alert { report: i, metres: centre.metres, offset: centre.offset_metres, at: [r.lat, r.lon] });
            }
            // Every geometry point is within `reach` of the centre, so none can be
            // close enough. The route measures offsets on a local flat map, not
            // by haversine, so the bound is padded.
            if centre.offset_metres - 1.01 * r.reach - 1. > close {
                return None;
            }
            nearest(track, &r.geometry)
                .filter(|(p, _)| p.offset_metres <= close)
                .map(|(p, at)| Alert { report: i, metres: p.metres, offset: p.offset_metres, at })
        })
        .collect();
    hits.sort_by(|a, b| a.metres.total_cmp(&b.metres));
    hits
}

/// The point of the geometry nearest the route, sampled every SAMPLE_METRES
/// or, for long geometry, MAX_SAMPLES times in all.
fn nearest(track: &Track, geometry: &[Vec<[f64; 2]>]) -> Option<(forgesworn_map::track::TrackPosition, [f64; 2])> {
    let length: f64 = geometry.iter().flat_map(|part| part.windows(2)).map(|p| crate::distance(p[0][0], p[0][1], p[1][0], p[1][1])).sum();
    let spacing = SAMPLE_METRES.max(length / MAX_SAMPLES);
    let mut best: Option<(forgesworn_map::track::TrackPosition, [f64; 2])> = None;
    let mut consider = |p: [f64; 2]| {
        if let Ok(at) = track.locate(p, None, 0.) {
            if best.as_ref().is_none_or(|(b, _)| at.offset_metres < b.offset_metres) {
                best = Some((at, p));
            }
        }
    };
    for part in geometry {
        if let Some(first) = part.first() {
            consider(*first);
        }
        for pair in part.windows(2) {
            let ([a, b], [c, d]) = (pair[0], pair[1]);
            let steps = (crate::distance(a, b, c, d) / spacing).ceil().clamp(1., MAX_SAMPLES) as usize;
            for k in 1..=steps {
                let t = k as f64 / steps as f64;
                consider([a + (c - a) * t, b + (d - b) * t]);
            }
        }
    }
    best
}

/// As `alerts_near`, with the source's own distance, by centre point only.
pub fn alerts_within(track: &Track, reports: &[Report], near: f64) -> Vec<Alert> {
    let mut hits: Vec<Alert> = reports
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let pos = track.locate([r.lat, r.lon], None, 0.).ok()?;
            (pos.offset_metres <= near).then_some(Alert { report: i, metres: pos.metres, offset: pos.offset_metres, at: [r.lat, r.lon] })
        })
        .collect();
    hits.sort_by(|a, b| a.metres.total_cmp(&b.metres));
    hits
}

/// One report as JSON, with only the fields its source carries.
pub fn report_json(source: Source, r: &Report) -> Value {
    let text = |s: &String| (!s.is_empty()).then(|| Value::Str(s.clone()));
    obj(vec![
        ("lat", Some(Value::Num(r.lat))),
        ("lon", Some(Value::Num(r.lon))),
        ("kind", Some(Value::Str(r.kind.clone()))),
        ("title", Some(Value::Str(r.title.clone()))),
        ("times", (source == Source::Wales).then(|| Value::Str(r.times.clone()))),
        ("detail", text(&r.detail)),
        ("status", text(&r.status)),
        ("start", r.window.map(|w| Value::Num(w.0))),
        ("end", r.window.map(|w| Value::Num(w.1))),
        ("geometry", (!r.geometry.is_empty()).then(|| geometry_json(&r.geometry))),
    ])
}

fn geometry_json(geometry: &[Vec<[f64; 2]>]) -> Value {
    Value::Arr(
        geometry
            .iter()
            .map(|part| Value::Arr(part.iter().map(|p| Value::Arr(vec![Value::Num(p[0]), Value::Num(p[1])])).collect()))
            .collect(),
    )
}

/// A current snapshot as JSON: its provenance, when to judge it again, the
/// distance its reports are matched within, and every current report.
pub fn bulletin_json(bulletin: &Bulletin) -> Value {
    let source = bulletin.source;
    obj(vec![
        ("source", Some(Value::Str(source.name().into()))),
        ("asOf", Some(Value::Num(bulletin.as_of))),
        ("credit", Some(Value::Str(bulletin.credit.clone()))),
        ("expires", Some(Value::Num(bulletin.expires))),
        ("nextChange", bulletin.next_change.map(Value::Num)),
        ("near", Some(Value::Num(source.near_metres()))),
        ("nearGeometry", Some(Value::Num(source.geometry_metres()))),
        ("reports", Some(Value::Arr(bulletin.reports.iter().map(|r| report_json(source, r)).collect()))),
    ])
}

/// Serialise matched alerts with their report text.
pub fn alerts_json(bulletin: &Bulletin, alerts: &[Alert]) -> Value {
    Value::Arr(
        alerts
            .iter()
            .map(|a| {
                let r = &bulletin.reports[a.report];
                let text = |s: &String| (!s.is_empty()).then(|| Value::Str(s.clone()));
                obj(vec![
                    ("metres", Some(Value::Num(a.metres))),
                    ("offset", Some(Value::Num(a.offset))),
                    ("source", Some(Value::Str(bulletin.source.name().into()))),
                    ("kind", Some(Value::Str(r.kind.clone()))),
                    ("title", Some(Value::Str(r.title.clone()))),
                    ("times", Some(Value::Str(r.times.clone()))),
                    ("detail", text(&r.detail)),
                    ("status", text(&r.status)),
                    ("start", r.window.map(|w| Value::Num(w.0))),
                    ("end", r.window.map(|w| Value::Num(w.1))),
                    ("lat", Some(Value::Num(r.lat))),
                    ("lon", Some(Value::Num(r.lon))),
                    ("at", Some(Value::Arr(vec![Value::Num(a.at[0]), Value::Num(a.at[1])]))),
                    ("geometry", (!r.geometry.is_empty()).then(|| geometry_json(&r.geometry))),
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
    fn a_crossing_anywhere_along_a_segment_is_found_within_five_metres() {
        // An east-west drive, crossed by a 300 m north-south line at every
        // twentieth of its length. Sampling every 10 m puts a sample within
        // 5 m of the crossing; coarser sampling misses that at most fractions.
        let (lat, lon) = (55.95, -3.20);
        let track = Track::new(&[[lat, lon - 0.01], [lat, lon + 0.01]]).unwrap();
        let degrees = |m: f64| m / (6_371_000. * std::f64::consts::PI / 180.);
        for i in 1..20 {
            let north = 300. * i as f64 / 20.;
            let line = vec![vec![[lat + degrees(north), lon], [lat - degrees(300. - north), lon]]];
            let (at, point) = nearest(&track, &line).unwrap();
            assert!(at.offset_metres <= 5., "crossing {north} m from the north end: {} m", at.offset_metres);
            assert!(crate::distance(point[0], point[1], lat, lon) <= 5., "pin {point:?} for {north} m");
        }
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

    const HOUR: f64 = 3_600_000.;

    fn scotland(as_of: f64, reports: &str) -> Value {
        let text = format!(
            r#"{{"version":1,"asOf":{as_of},"lifetime":108000000,"interval":"daily","credit":"Contains Scottish Road Works Register data, 2026. Public sector information licensed under the Open Government Licence v3.0.","reports":[{reports}]}}"#
        );
        parse(text.as_bytes()).unwrap()
    }

    fn works(id: &str, start: f64, end: f64) -> String {
        format!(
            r#"{{"id":"{id}","lat":55.9521,"lon":-3.1965,"kind":"closure","title":"Princes Street, Edinburgh: road closed","detail":"between Hanover Street and Frederick Street","status":"active","start":{start},"end":{end}}}"#
        )
    }

    #[test]
    fn scottish_closure_ends_while_welsh_reports_stay_current() {
        let wales = bulletin(NOW - 60000., "");
        let data = scotland(NOW - 4. * HOUR, &[works("A/1", NOW - HOUR, NOW + 10. * 60000.), works("B/1", NOW - HOUR, NOW + 5. * HOUR)].join(","));
        let before = Source::Scotland.parse(&data, NOW).unwrap();
        assert_eq!(before.reports.len(), 2);
        assert_eq!(before.next_change, Some(NOW + 10. * 60000.));
        // Eleven minutes later the first closure has ended on the device,
        // without a new download; Wales is still within its own lifetime.
        let later = NOW + 11. * 60000.;
        let after = Source::Scotland.parse(&data, later).unwrap();
        assert_eq!(after.reports.iter().map(|r| r.window.unwrap().1).collect::<Vec<_>>(), [NOW + 5. * HOUR]);
        assert_eq!(Source::Wales.parse(&bulletin(later - 60000., ""), later).unwrap().reports.len(), 2);
        assert!(Source::Wales.parse(&wales, later).is_ok());
    }

    #[test]
    fn each_source_keeps_its_own_freshness() {
        let fresh_wales = bulletin(NOW - 60000., "");
        let stale_wales = bulletin(NOW - WALES_LIFETIME_MS, "");
        let fresh_scotland = scotland(NOW - 20. * HOUR, &works("A/1", NOW - HOUR, NOW + HOUR));
        let stale_scotland = scotland(NOW - SCOTLAND_LIFETIME_MS, &works("A/1", NOW - HOUR, NOW + HOUR));
        assert!(Source::Scotland.parse(&stale_scotland, NOW).is_err());
        assert!(Source::Wales.parse(&fresh_wales, NOW).is_ok());
        assert!(Source::Wales.parse(&stale_wales, NOW).is_err());
        assert!(Source::Scotland.parse(&fresh_scotland, NOW).is_ok());
        // A Welsh file is never read as Scottish, or the other way round.
        assert!(Source::Scotland.parse(&fresh_wales, NOW).is_err());
        assert!(Source::Wales.parse(&fresh_scotland, NOW).is_err());
    }

    #[test]
    fn planned_works_start_on_time_and_damage_is_refused() {
        let data = scotland(NOW - HOUR, &[works("A/1", NOW + 2. * HOUR, NOW + 6. * HOUR), works("B/1", NOW + 40. * HOUR, NOW + 50. * HOUR)].join(","));
        let snapshot = Source::Scotland.parse(&data, NOW).unwrap();
        assert_eq!(snapshot.reports.len(), 1, "works beyond the snapshot's life are left out");
        assert_eq!(snapshot.next_change, Some(NOW + 2. * HOUR));
        for damaged in [
            works("A/1", NOW + HOUR, NOW),
            works("A/1", NOW, NOW + HOUR).replace("55.9521", "51.5"),
            works("A/1", NOW, NOW + HOUR).replace("closure", "rumour"),
            works("A/1", NOW, NOW + HOUR).replace("active", "maybe"),
            works("A/1", NOW + 0.5, NOW + HOUR),
        ] {
            assert!(Source::Scotland.parse(&scotland(NOW, &damaged), NOW).is_err(), "{damaged}");
        }
        assert!(Source::Scotland.parse(&scotland(NOW + 120001., ""), NOW).is_err());
        assert_eq!(Source::Scotland.parse(&scotland(NOW, ""), NOW).unwrap().reports.len(), 0);
    }

    #[test]
    fn scottish_works_match_only_on_or_beside_the_drive() {
        let track = Track::new(&[[55.9500, -3.2000], [55.9540, -3.1930]]).unwrap();
        let beside = works("A/1", NOW - HOUR, NOW + HOUR);
        // About 150 m off the line: near enough for a Welsh trunk road, not here.
        let side_street = beside.replace("55.9521", "55.9540");
        let data = Source::Scotland.parse(&scotland(NOW, &[beside, side_street].join(",")), NOW).unwrap();
        let near = alerts_within(&track, &data.reports, Source::Scotland.near_metres());
        assert_eq!(near.iter().map(|a| a.report).collect::<Vec<_>>(), [0], "{near:?}");
    }

    #[test]
    fn coverage_is_per_source() {
        for (place, lat, lon, wales, scotland) in [
            ("Cardiff", 51.48, -3.18, true, false),
            ("Rhayader", 52.30, -3.51, true, false),
            ("Bristol", 51.45, -2.59, false, false),
            ("Liverpool", 53.41, -2.98, false, false),
            ("Edinburgh", 55.95, -3.19, false, true),
            ("Lerwick", 60.15, -1.15, false, true),
            ("Kirkwall", 58.98, -2.96, false, true),
            ("Peterhead", 57.50, -1.78, false, true),
            ("Stornoway", 58.21, -6.39, false, true),
            ("Carlisle", 54.89, -2.93, false, false),
            ("Newcastle", 54.97, -1.61, false, false),
            ("West Kirby", 53.37, -3.18, false, false),
            ("Birkenhead", 53.39, -3.02, false, false),
            ("Neston", 53.29, -3.06, false, false),
            ("Chester", 53.19, -2.89, false, false),
            ("Oswestry", 52.86, -3.05, false, false),
            ("Gobowen", 52.89, -3.04, false, false),
            ("Chirbury", 52.58, -3.09, false, false),
            ("Kington", 52.20, -3.03, false, false),
            ("Tutshill", 51.65, -2.66, false, false),
            ("Sedbury", 51.63, -2.65, false, false),
            ("St Briavels", 51.74, -2.64, false, false),
            ("Wrexham", 53.046, -2.993, true, false),
            ("Llangollen", 52.97, -3.17, true, false),
            ("Welshpool", 52.659, -3.147, true, false),
            ("Abergavenny", 51.82, -3.02, true, false),
            ("Monmouth", 51.812, -2.716, true, false),
            ("Chepstow", 51.641, -2.674, true, false),
            ("Flint", 53.25, -3.13, true, false),
            ("Saltney", 53.17, -2.93, true, false),
            ("Prestatyn", 53.34, -3.41, true, false),
            ("Holyhead", 53.31, -4.63, true, false),
            ("Rathlin Island", 55.29, -6.20, false, false),
            ("Fair Head", 55.22, -6.15, false, false),
            ("Donaghadee", 54.64, -5.53, false, false),
            ("Malin Head", 55.38, -7.37, false, false),
            ("Douglas", 54.15, -4.48, false, false),
            ("Mull of Kintyre", 55.29, -5.80, false, true),
            ("Mull of Galloway", 54.635, -4.86, false, true),
            ("Portpatrick", 54.84, -5.12, false, true),
            ("Portnahaven", 55.68, -6.51, false, true),
            ("Gretna", 55.00, -3.06, false, true),
        ] {
            assert_eq!((Source::Wales.covers(lat, lon), Source::Scotland.covers(lat, lon)), (wales, scotland), "{place}");
        }
    }

    #[test]
    fn an_unknown_clock_refuses_every_snapshot() {
        for now in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(parse_wales(&bulletin(NOW, ""), now).is_err());
        }
    }

    #[test]
    fn coverage_is_the_share_of_the_route_in_the_area() {
        // London to Edinburgh up the A1: only the last stretch is in Scotland.
        let a1 = [[51.51, -0.13], [52.57, -0.24], [53.80, -1.10], [54.97, -1.61], [55.78, -2.00], [55.95, -3.19]];
        let share = coverage(Source::Scotland, &a1);
        assert!(share > 0.05 && share < 0.3, "{share}");
        assert_eq!(coverage(Source::Wales, &a1), 0.0);
        let cardiff = [[51.48, -3.18], [51.49, -3.18]];
        assert_eq!(coverage(Source::Wales, &cardiff), 1.0);
        assert_eq!(coverage(Source::Wales, &[[51.48, -3.18]]), 1.0);
        assert_eq!(coverage(Source::Wales, &[]), 0.0);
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
