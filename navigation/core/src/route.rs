//! Router requests and responses. Ported from src/engines/valhalla.ts,
//! docs/drive.js and journeyFor in docs/guidance.js, which remain the oracles.

use crate::geo::{decode_polyline, distance};
use crate::json::{field, flag, js_len, js_slice, js_trim, num, obj, text, Value};
use crate::lanes::{self, Junction};

/// Travel mode for one person's journey.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Walk,
    Cycle,
    Drive,
}

impl Mode {
    pub fn parse(name: &str) -> Option<Mode> {
        match name {
            "walk" => Some(Mode::Walk),
            "cycle" => Some(Mode::Cycle),
            "drive" => Some(Mode::Drive),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Mode::Walk => "walk",
            Mode::Cycle => "cycle",
            Mode::Drive => "drive",
        }
    }
    fn costing(self) -> &'static str {
        match self {
            Mode::Walk => "pedestrian",
            Mode::Cycle => "bicycle",
            Mode::Drive => "auto",
        }
    }
}

/// A latitude and longitude in degrees.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub lat: f64,
    pub lon: f64,
}

impl Point {
    pub fn read(value: Option<&Value>) -> Result<Point, &'static str> {
        let value = value.ok_or("Missing location")?;
        let lat = value.get("lat").and_then(Value::num).ok_or("Invalid location")?;
        let lon = value.get("lon").and_then(Value::num).ok_or("Invalid location")?;
        if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
            return Err("Invalid location");
        }
        Ok(Point { lat, lon })
    }
}

/// Driving filters and the Valhalla flag each one must clear.
const AVOID: [(&str, &str); 3] = [("tolls", "toll"), ("motorways", "highway"), ("ferries", "ferry")];

/// The compact filter list accepted by Directions and saved journeys.
pub fn valid_avoid(value: &Value) -> bool {
    let Some(items) = value.arr() else { return false };
    let mut seen: Vec<&str> = Vec::new();
    !items.is_empty()
        && items.len() <= 3
        && items.iter().all(|item| match item.str() {
            Some(key) if AVOID.iter().any(|(k, _)| *k == key) && !seen.contains(&key) => {
                seen.push(key);
                true
            }
            _ => false,
        })
}

fn read_avoid(value: Option<&Value>, mode: Mode) -> Result<Vec<String>, &'static str> {
    match value {
        None => Ok(Vec::new()),
        Some(Value::Arr(items)) if items.is_empty() => Ok(Vec::new()),
        Some(list) => {
            if mode != Mode::Drive || !valid_avoid(list) {
                return Err("Unknown driving option");
            }
            Ok(list.arr().unwrap_or(&[]).iter().filter_map(|v| v.str().map(str::to_string)).collect())
        }
    }
}

/// A validated request for one person's road journey.
#[derive(Debug, Clone)]
pub struct Request {
    pub from: Point,
    pub to: Point,
    pub mode: Mode,
    pub avoid: Vec<String>,
    pub alternates: bool,
}

impl Request {
    /// Read `{from, to, mode, avoid?, alternates?}`.
    pub fn read(input: &Value) -> Result<Request, &'static str> {
        let mode = field(input, "mode").and_then(Value::str).and_then(Mode::parse).ok_or("Unknown travel mode")?;
        Ok(Request {
            from: Point::read(field(input, "from"))?,
            to: Point::read(field(input, "to"))?,
            mode,
            avoid: read_avoid(field(input, "avoid"), mode)?,
            alternates: field(input, "alternates").is_some_and(Value::truthy),
        })
    }

    /// The router body. Locations carry only latitude and longitude.
    /// The request as a host sends it to `nav_route_request`.
    pub fn json(&self) -> Value {
        let point = |p: Point| obj(vec![("lat", num(p.lat)), ("lon", num(p.lon))]);
        obj(vec![
            ("from", Some(point(self.from))),
            ("to", Some(point(self.to))),
            ("mode", text(self.mode.name())),
            (
                "avoid",
                (!self.avoid.is_empty()).then(|| Value::Arr(self.avoid.iter().map(|k| Value::Str(k.clone())).collect())),
            ),
            ("alternates", self.alternates.then_some(Value::Bool(true))),
        ])
    }

    pub fn body(&self) -> Value {
        let point = |p: Point| obj(vec![("lat", num(p.lat)), ("lon", num(p.lon))]);
        obj(vec![
            ("alternates", self.alternates.then(|| Value::Num(2.))),
            ("locations", Some(Value::Arr(vec![point(self.from), point(self.to)]))),
            ("costing", text(self.mode.costing())),
            ("directions_type", text("instructions")),
            ("language", text("en-GB")),
            ("units", text("kilometers")),
            (
                "avoid",
                (!self.avoid.is_empty()).then(|| Value::Arr(self.avoid.iter().map(|k| Value::Str(k.clone())).collect())),
            ),
            // The gateway adds lane diagrams to a drive from a second pass of the
            // same request (docs/drive.js). Nothing about the traveller is added.
            ("lanes", (self.mode == Mode::Drive).then_some(Value::Bool(true))),
        ])
    }
}

/// Optional exit sign text, bounded as in the TypeScript adapter.
fn decode_sign(raw: Option<&Value>) -> Option<Value> {
    let raw = raw.filter(|v| v.is_obj())?;
    let read = |key: &str| -> Option<Value> {
        let elements = raw.get(key)?.arr()?;
        let mut labels: Vec<String> = Vec::new();
        for entry in elements.iter().take(16) {
            let Some(text) = entry.get("text").and_then(Value::str) else { continue };
            if js_len(text) > 120 {
                continue;
            }
            let label = text.split_whitespace().collect::<Vec<_>>().join(" ");
            if !label.is_empty() && !labels.contains(&label) {
                labels.push(label);
            }
            if labels.len() == 8 {
                break;
            }
        }
        (!labels.is_empty()).then(|| Value::Arr(labels.into_iter().map(Value::Str).collect()))
    };
    let sign = obj(vec![
        ("exitNumbers", read("exit_number_elements")),
        ("branches", read("exit_branch_elements")),
        ("towards", read("exit_toward_elements")),
        ("names", read("exit_name_elements")),
    ]);
    match &sign {
        Value::Obj(fields) if !fields.is_empty() => Some(sign),
        _ => None,
    }
}

/// One manoeuvre in the saved journey format. `text` is absent when the
/// router supplied neither an instruction nor a street name.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub index: Option<f64>,
    pub kind: Option<u32>,
    pub roundabout_exit: Option<u32>,
    pub sign: Option<Value>,
    pub ferry: bool,
    pub street: Option<String>,
    pub speech: Option<String>,
    pub text: Option<String>,
    pub minutes: f64,
    /// Not saved. Used to describe the main roads of each option.
    pub metres: f64,
}

/// One decoded road option.
#[derive(Debug, Clone)]
pub struct Route {
    pub seconds: f64,
    pub metres: f64,
    /// The router's own length in km, kept as sent for a walk's `distanceKm`.
    pub km: f64,
    /// Latitude-first road shape.
    pub path: Vec<[f64; 2]>,
    pub steps: Vec<Step>,
    pub toll: bool,
    pub ferry: bool,
    pub motorway: bool,
    pub start_gap: u32,
    pub end_gap: u32,
    /// Lane diagrams along a drive, when the gateway sent them.
    pub lanes: Vec<Junction>,
    /// The planner's warnings for this option (docs/choices.js
    /// journeyChoices), read from the manoeuvres alone: Ferry, Tolls, Rough
    /// surface, in that order.
    pub warnings: Vec<&'static str>,
}

const ROUNDABOUT_ENTER: u32 = 26;

fn maneuver_step(m: &Value) -> Step {
    let kind = m.get("type").and_then(Value::num);
    let names: Option<Vec<&Value>> = field(m, "street_names").and_then(Value::arr).filter(|a| !a.is_empty()).map(|a| a.iter().collect());
    let exit = m
        .get("roundabout_exit_count")
        .and_then(Value::num)
        .filter(|n| n.fract() == 0. && *n > 0. && *n <= 99.);
    let kind = kind.filter(|t| t.fract() == 0. && (0. ..=38.).contains(t)).map(|t| t as u32);
    let instruction = m.get("instruction");
    let text = match instruction {
        Some(v) if v.truthy() => v.str().map(str::to_string),
        _ => names.as_ref().and_then(|names| {
            names.iter().map(|n| n.str()).collect::<Option<Vec<_>>>().map(|parts| parts.join(" / "))
        }),
    };
    let speech = m
        .get("verbal_pre_transition_instruction")
        .filter(|v| v.truthy())
        .and_then(Value::str)
        .map(|s| js_slice(js_trim(s), 500))
        .filter(|s| !s.is_empty());
    Step {
        index: m.get("begin_shape_index").and_then(Value::num),
        kind,
        roundabout_exit: if kind == Some(ROUNDABOUT_ENTER) { exit.map(|n| n as u32) } else { None },
        sign: decode_sign(m.get("sign")),
        ferry: m.get("ferry").is_some_and(Value::truthy),
        street: names.as_ref().and_then(|n| n[0].str()).map(|s| js_slice(s, 100)),
        speech,
        text,
        minutes: m.get("time").and_then(Value::num).unwrap_or(f64::NAN) / 60.,
        metres: m.get("length").and_then(Value::num).unwrap_or(0.) * 1000.,
    }
}

/// Metres between a requested pin and the end of the road shape. Small
/// differences inside the arrival zone are ignored.
fn gap(point: Point, end: [f64; 2]) -> u32 {
    let metres = distance(point.lat, point.lon, end[0], end[1]);
    if metres > 500. {
        metres.ceil() as u32
    } else if metres > 15. {
        metres.round() as u32
    } else {
        0
    }
}

fn has(trip: &Value, flag_name: &str) -> bool {
    let summary = trip.get("summary");
    let leg = trip.get("legs").and_then(Value::arr).and_then(|l| l.first());
    summary.and_then(|s| s.get(&format!("has_{flag_name}"))).is_some_and(Value::truthy)
        || leg.and_then(|l| l.get("maneuvers")).and_then(Value::arr).is_some_and(|ms| {
            ms.iter().any(|m| m.get(flag_name).is_some_and(Value::truthy))
        })
}

fn decode_trip(trip: &Value, request: &Request) -> Result<Route, &'static str> {
    let summary = trip.get("summary").ok_or("Invalid Valhalla trip")?;
    let time = summary.get("time").and_then(Value::num).ok_or("Invalid Valhalla trip")?;
    let length = summary.get("length").and_then(Value::num).ok_or("Invalid Valhalla trip")?;
    let legs = trip.get("legs").and_then(Value::arr).ok_or("Invalid Valhalla trip")?;
    if !time.is_finite() || time < 0. || !length.is_finite() || length < 0. || legs.len() != 1 {
        return Err("Invalid Valhalla trip");
    }
    let shape = legs[0].get("shape").and_then(Value::str).filter(|s| !s.is_empty()).ok_or("Missing route shape")?;
    let path = decode_polyline(shape, 1e6)?;
    let maneuvers = legs[0].get("maneuvers").and_then(Value::arr).ok_or("Invalid Valhalla trip")?;
    let steps = maneuvers.iter().map(maneuver_step).collect();
    let marked = |key: &str| maneuvers.iter().any(|m| m.get(key).is_some_and(Value::truthy));
    let warnings = [("ferry", "Ferry"), ("toll", "Tolls"), ("rough", "Rough surface")]
        .into_iter()
        .filter_map(|(key, label)| marked(key).then_some(label))
        .collect();
    let lanes = if request.mode == Mode::Drive { lanes::decode(legs[0].get("lane_guidance"), &path) } else { Vec::new() };
    Ok(Route {
        seconds: time,
        metres: length * 1000.,
        km: length,
        start_gap: gap(request.from, path[0]),
        end_gap: gap(request.to, path[path.len() - 1]),
        path,
        steps,
        toll: has(trip, "toll"),
        ferry: has(trip, "ferry"),
        motorway: has(trip, "highway"),
        lanes,
        warnings,
    })
}

/// Valhalla's cost weights are preferences. Keep only paths whose summary and
/// every manoeuvre clear each requested filter (docs/drive.js matchingDrives).
fn matching<'a>(trips: Vec<&'a Value>, avoid: &[String]) -> Result<Vec<&'a Value>, &'static str> {
    if avoid.is_empty() {
        return Ok(trips);
    }
    let keep: Vec<&'a Value> = trips
        .into_iter()
        .filter(|path| {
            let Some(legs) = path.get("legs").and_then(Value::arr).filter(|l| l.len() == 1) else { return false };
            let leg = &legs[0];
            avoid.iter().all(|key| {
                let name = AVOID.iter().find(|(k, _)| k == key).map(|(_, f)| *f).unwrap_or("");
                let flag_key = format!("has_{name}");
                path.get("summary").and_then(|s| s.get(&flag_key)) == Some(&Value::Bool(false))
                    && !leg.get("summary").and_then(|s| s.get(&flag_key)).is_some_and(Value::truthy)
                    && leg.get("maneuvers").and_then(Value::arr).is_some_and(|ms| {
                        !ms.is_empty() && ms.iter().all(|m| m.is_obj() && !m.get(name).is_some_and(Value::truthy))
                    })
            })
        })
        .collect();
    if keep.is_empty() {
        return Err("No matching drive found");
    }
    Ok(keep)
}

/// Decode the preferred route and up to two distinct alternatives. A damaged
/// optional path never invalidates the main route.
pub fn decode_routes(response: &Value, request: &Request) -> Result<Vec<Route>, &'static str> {
    let mut trips = vec![response.get("trip").ok_or("Invalid Valhalla trip")?];
    if let Some(alternates) = response.get("alternates").and_then(Value::arr) {
        trips.extend(alternates.iter().take(2).filter_map(|item| item.get("trip")));
    }
    let trips = matching(trips, &request.avoid)?;
    let shape = |trip: &Value| -> Option<String> {
        trip.get("legs")?.arr()?.first()?.get("shape")?.str().map(str::to_string)
    };
    let mut routes = vec![decode_trip(trips[0], request)?];
    let mut seen = vec![shape(trips[0])];
    if request.alternates {
        for trip in trips.iter().skip(1) {
            let key = shape(trip);
            if key.is_none() || seen.contains(&key) {
                continue;
            }
            if let Ok(route) = decode_trip(trip, request) {
                routes.push(route);
                seen.push(key);
            }
        }
    }
    Ok(routes)
}

/// The saved journey format shared with the planner (journeyFor, version 1).
pub fn journey_json(route: &Route, name: &str, mode: Mode, avoid: &[String]) -> Value {
    let steps = route
        .steps
        .iter()
        .map(|s| {
            obj(vec![
                ("index", s.index.map(Value::Num)),
                ("type", s.kind.map(|k| Value::Num(k as f64))),
                ("roundaboutExit", s.roundabout_exit.map(|k| Value::Num(k as f64))),
                ("sign", s.sign.clone()),
                ("ferry", s.ferry.then_some(Value::Bool(true))),
                ("street", s.street.clone().map(Value::Str)),
                ("speech", s.speech.clone().map(Value::Str)),
                ("text", s.text.clone().map(Value::Str)),
                ("minutes", num(s.minutes)),
            ])
        })
        .collect();
    obj(vec![
        ("version", num(1.)),
        ("laneGuidance", (mode == Mode::Drive && !route.lanes.is_empty()).then(|| lanes::junctions_json(&route.lanes))),
        (
            "avoid",
            (mode == Mode::Drive && !avoid.is_empty())
                .then(|| Value::Arr(avoid.iter().map(|k| Value::Str(k.clone())).collect())),
        ),
        ("startGap", (route.start_gap > 0).then(|| Value::Num(route.start_gap as f64))),
        ("endGap", (route.end_gap > 0).then(|| Value::Num(route.end_gap as f64))),
        ("name", text(name)),
        ("mode", text(mode.name())),
        (
            "path",
            Some(Value::Arr(
                route.path.iter().map(|[lat, lon]| Value::Arr(vec![Value::Num(*lat), Value::Num(*lon)])).collect(),
            )),
        ),
        ("steps", Some(Value::Arr(steps))),
    ])
}

/// The two named roads carrying most of a route, for a short "via" label.
pub fn main_roads(route: &Route) -> Vec<String> {
    let mut roads: Vec<(String, f64)> = Vec::new();
    for step in &route.steps {
        let Some(street) = &step.street else { continue };
        match roads.iter_mut().find(|(name, _)| name == street) {
            Some(entry) => entry.1 += step.metres,
            None => roads.push((street.clone(), step.metres)),
        }
    }
    // Stable: equal lengths keep travel order.
    roads.sort_by(|a, b| b.1.total_cmp(&a.1));
    roads.into_iter().take(2).map(|(name, _)| name).collect()
}

/// Short reasons to choose each option, relative to the others.
pub fn reasons(routes: &[Route]) -> Vec<Vec<&'static str>> {
    let fastest = routes.iter().map(|r| r.seconds).fold(f64::INFINITY, f64::min);
    let shortest = routes.iter().map(|r| r.metres).fold(f64::INFINITY, f64::min);
    let others = |i: usize, test: fn(&Route) -> bool| routes.iter().enumerate().any(|(j, r)| j != i && test(r));
    routes
        .iter()
        .enumerate()
        .map(|(i, route)| {
            let mut out = Vec::new();
            if route.seconds == fastest {
                out.push("Fastest");
            }
            if routes.len() > 1 && route.metres == shortest {
                out.push("Shortest");
            }
            if !route.toll && others(i, |r| r.toll) {
                out.push("No tolls");
            }
            if !route.motorway && others(i, |r| r.motorway) {
                out.push("Avoids motorways");
            }
            if !route.ferry && others(i, |r| r.ferry) {
                out.push("No ferry");
            }
            out
        })
        .collect()
}

/// A compact comparison of every option for display.
pub fn summary(routes: &[Route]) -> Value {
    let fastest = routes.iter().map(|r| r.seconds).fold(f64::INFINITY, f64::min);
    let shortest = routes.iter().map(|r| r.metres).fold(f64::INFINITY, f64::min);
    let why = reasons(routes);
    Value::Arr(
        routes
            .iter()
            .zip(why)
            .map(|(route, why)| {
                obj(vec![
                    ("seconds", num(route.seconds)),
                    ("metres", num(route.metres)),
                    ("slowerSeconds", num(route.seconds - fastest)),
                    ("longerMetres", num(route.metres - shortest)),
                    ("toll", flag(route.toll)),
                    ("ferry", flag(route.ferry)),
                    ("motorway", flag(route.motorway)),
                    ("turns", num(route.steps.len() as f64)),
                    ("via", Some(Value::Arr(main_roads(route).into_iter().map(Value::Str).collect()))),
                    ("reasons", Some(Value::Arr(why.into_iter().map(|r| Value::Str(r.to_string())).collect()))),
                    ("startGap", num(route.start_gap as f64)),
                    ("endGap", num(route.end_gap as f64)),
                    (
                        "path",
                        Some(Value::Arr(
                            route
                                .path
                                .iter()
                                .map(|[lat, lon]| Value::Arr(vec![Value::Num(*lat), Value::Num(*lon)]))
                                .collect(),
                        )),
                    ),
                ])
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn encode(points: &[[f64; 2]]) -> String {
        let mut out = String::new();
        let (mut plat, mut plon) = (0i64, 0i64);
        for [lat, lon] in points {
            let (lat, lon) = ((lat * 1e6).round() as i64, (lon * 1e6).round() as i64);
            for delta in [lat - plat, lon - plon] {
                let mut v = if delta < 0 { !(delta << 1) } else { delta << 1 };
                while v >= 0x20 {
                    out.push(char::from_u32(((0x20 | (v & 0x1f)) + 63) as u32).unwrap());
                    v >>= 5;
                }
                out.push(char::from_u32((v + 63) as u32).unwrap());
            }
            plat = lat;
            plon = lon;
        }
        out
    }

    fn trip(points: &[[f64; 2]], toll: bool, seconds: f64) -> String {
        format!(
            r#"{{"summary":{{"time":{seconds},"length":1.2,"has_toll":{toll}}},"legs":[{{"shape":"{}","maneuvers":[
            {{"type":1,"instruction":"Drive north on Station Road.","time":30,"length":0.6,"begin_shape_index":0,"street_names":["Station Road"],"verbal_pre_transition_instruction":"  Drive north.  "}},
            {{"type":26,"roundabout_exit_count":2,"instruction":"Enter the roundabout and take the 2nd exit.","time":20,"length":0.6,"begin_shape_index":1,"toll":{toll},"sign":{{"exit_toward_elements":[{{"text":" Cardiff  Bay "}},{{"text":"Cardiff Bay"}}]}}}},
            {{"type":4,"instruction":"You have arrived.","time":0,"length":0,"begin_shape_index":2}}]}}]}}"#,
            encode(points).replace('\\', "\\\\")
        )
    }

    fn request(alternates: bool, avoid: &str) -> Request {
        let text = format!(
            r#"{{"from":{{"lat":51.48,"lon":-3.18}},"to":{{"lat":51.49,"lon":-3.18}},"mode":"drive","alternates":{alternates}{avoid}}}"#
        );
        Request::read(&parse(text.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn builds_a_minimal_request() {
        let body = crate::json::write(&request(true, r#","avoid":["tolls"]"#).body());
        assert_eq!(
            body,
            r#"{"alternates":2,"locations":[{"lat":51.48,"lon":-3.18},{"lat":51.49,"lon":-3.18}],"costing":"auto","directions_type":"instructions","language":"en-GB","units":"kilometers","avoid":["tolls"],"lanes":true}"#
        );
        let walk = parse(br#"{"from":{"lat":1,"lon":0},"to":{"lat":0,"lon":0},"mode":"walk"}"#).unwrap();
        assert!(!crate::json::write(&Request::read(&walk).unwrap().body()).contains("lanes"), "Only a drive asks for lanes");
        let bad = parse(br#"{"from":{"lat":91,"lon":0},"to":{"lat":0,"lon":0},"mode":"drive"}"#).unwrap();
        assert!(Request::read(&bad).is_err());
        let walk = parse(br#"{"from":{"lat":1,"lon":0},"to":{"lat":0,"lon":0},"mode":"walk","avoid":["tolls"]}"#).unwrap();
        assert!(Request::read(&walk).is_err());
    }

    #[test]
    fn decodes_steps_like_journey_for() {
        let a = [[51.48, -3.18], [51.485, -3.18], [51.49, -3.18]];
        let response = format!(r#"{{"trip":{}}}"#, trip(&a, false, 50.));
        let routes = decode_routes(&parse(response.as_bytes()).unwrap(), &request(false, "")).unwrap();
        let route = &routes[0];
        assert_eq!(route.path.len(), 3);
        assert_eq!(route.steps[0].speech.as_deref(), Some("Drive north."));
        assert_eq!(route.steps[0].street.as_deref(), Some("Station Road"));
        assert_eq!(route.steps[1].roundabout_exit, Some(2));
        let sign = route.steps[1].sign.as_ref().unwrap();
        assert_eq!(crate::json::write(sign), r#"{"towards":["Cardiff Bay"]}"#);
        assert_eq!((route.start_gap, route.end_gap), (0, 0));
        assert_eq!(main_roads(route), vec!["Station Road".to_string()]);
    }

    #[test]
    fn filters_alternates_that_keep_a_toll() {
        let a = [[51.48, -3.18], [51.485, -3.18], [51.49, -3.18]];
        let b = [[51.48, -3.18], [51.485, -3.17], [51.49, -3.18]];
        let response = format!(r#"{{"trip":{},"alternates":[{{"trip":{}}}]}}"#, trip(&a, true, 50.), trip(&b, false, 80.));
        let value = parse(response.as_bytes()).unwrap();
        assert_eq!(decode_routes(&value, &request(true, "")).unwrap().len(), 2);
        let routes = decode_routes(&value, &request(true, r#","avoid":["tolls"]"#)).unwrap();
        assert_eq!(routes.len(), 1);
        assert_eq!(routes[0].seconds, 80.);
        let all = decode_routes(&value, &request(true, "")).unwrap();
        assert_eq!(reasons(&all), vec![vec!["Fastest", "Shortest"], vec!["Shortest", "No tolls"]]);
    }
}
