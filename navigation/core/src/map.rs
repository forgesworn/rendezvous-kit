//! The street map's two shared rules, so every host agrees: which map squares
//! to fetch for a route, and how the follow camera turns and zooms.

use crate::json::{field, num, obj, Value};
use forgesworn_map::route_tiles;

/// The zoom levels a corridor holds, with the margin of squares kept around the route.
const LEVELS: [(u8, u8); 4] = [(10, 0), (12, 0), (14, 1), (15, 1)];
/// The most squares the finest level may hold before it narrows, then goes.
const FINEST_LIMIT: usize = 1500;

/// The squares along a route, as `[z, x, y]`, coarse levels first and each level in the order the route
/// reaches them, so a download cut short keeps the start. The route is `[lat, lon]` points.
pub fn corridor(path: &[[f64; 2]]) -> Result<Vec<[u32; 3]>, &'static str> {
    if path.is_empty() {
        return Err("Invalid route tile options");
    }
    let mut out = Vec::new();
    for (zoom, margin) in LEVELS {
        let mut margin = margin;
        if zoom == 15 && route_tiles(path, zoom, margin, FINEST_LIMIT)?.is_none() {
            margin = 0;
            if route_tiles(path, zoom, margin, FINEST_LIMIT)?.is_none() {
                continue;
            }
        }
        out.extend(along(path, zoom, margin)?.into_iter().map(|[x, y]| [zoom as u32, x, y]));
    }
    Ok(out)
}

/// One level's squares in the order the route first reaches them, each segment's own squares sorted.
fn along(path: &[[f64; 2]], zoom: u8, margin: u8) -> Result<Vec<[u32; 2]>, &'static str> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    let mut take = |tiles: Vec<[u32; 2]>| {
        for tile in tiles {
            if seen.insert(tile) {
                out.push(tile);
            }
        }
    };
    if path.len() == 1 {
        take(route_tiles(path, zoom, margin, usize::MAX)?.unwrap_or_default());
    }
    for pair in path.windows(2) {
        take(route_tiles(pair, zoom, margin, usize::MAX)?.unwrap_or_default());
    }
    Ok(out)
}

/// The corridor as `[[z, x, y], ...]` for a route given as `[[lat, lon], ...]`.
pub fn corridor_json(route: &Value) -> Result<Value, &'static str> {
    let points = route.arr().ok_or("Expected a route")?;
    let mut path = Vec::with_capacity(points.len());
    for point in points {
        let pair = point.arr().ok_or("Invalid route point")?;
        match (pair.first().and_then(Value::num), pair.get(1).and_then(Value::num)) {
            (Some(lat), Some(lon)) if pair.len() == 2 => path.push([lat, lon]),
            _ => return Err("Invalid route point"),
        }
    }
    let squares = corridor(&path)?;
    Ok(Value::Arr(squares.iter().map(|s| Value::Arr(s.iter().map(|n| Value::Num(*n as f64)).collect())).collect()))
}

fn turn(from: f64, to: f64) -> f64 {
    ((to - from + 540.) % 360.) - 180.
}

fn round(n: f64, places: i32) -> f64 {
    let k = 10f64.powi(places);
    (n * k).round() / k
}

/// The zoom a speed holds, in kilometres an hour, for each way of travelling.
fn speed_zoom(mode: &str, kmh: f64) -> f64 {
    match mode {
        "bike" => 17.,
        "foot" => 17.5,
        _ if kmh <= 25. => 17.,
        _ if kmh <= 50. => 16.5,
        _ if kmh <= 80. => 16.,
        _ if kmh <= 110. => 15.25,
        _ => 14.75,
    }
}

/// One step of the follow camera. The input carries the speed in metres a second, the GPS course, the route's
/// bearing, the way of travelling, the next manoeuvre's distance in metres, the time in milliseconds, whether
/// motion is reduced, and `state` from the last step. The output is the camera's bearing and zoom and the
/// `state` to give the next step. Bearing: the course at 2 m/s or more, else the route's, else the last;
/// changes under 3 degrees (10 when motion is reduced) are ignored and none turns faster than 90 degrees a
/// second. Zoom: by speed, a new band applying only after it has held for 4 s, raised to 16.5 within the
/// greater of 200 m and 10 s of the manoeuvre and for 3 s after.
pub fn follow(input: &Value) -> Result<Value, &'static str> {
    let get = |key: &str| field(input, key).and_then(Value::num).filter(|n| n.is_finite());
    let now = get("now").ok_or("Expected a time")?;
    let mode = field(input, "mode").and_then(Value::str).unwrap_or("drive");
    let reduced = field(input, "reduced").and_then(Value::bool).unwrap_or(false);
    let last = field(input, "state");
    let before = |key: &str| last.and_then(|s| field(s, key)).and_then(Value::num);
    let speed = get("speed").unwrap_or(0.).max(0.);

    let target = match (get("course"), get("route")) {
        (Some(course), _) if speed >= 2. => Some(course.rem_euclid(360.)),
        (_, Some(route)) => Some(route.rem_euclid(360.)),
        _ => None,
    };
    let bearing = match (before("bearing"), target) {
        (None, target) => target.unwrap_or(0.),
        (Some(old), None) => old,
        (Some(old), Some(want)) => {
            let gap = turn(old, want);
            if gap.abs() < if reduced { 10. } else { 3. } {
                old
            } else {
                let step = if reduced { 180. } else { 90. * ((now - before("at").unwrap_or(now)) / 1000.).clamp(0., 1.) };
                (old + gap.clamp(-step, step) + 360.) % 360.
            }
        }
    };

    let band = speed_zoom(mode, speed * 3.6);
    let (mut zoom, mut pending, mut since) = (band, None, now);
    if let Some(old) = before("zoom") {
        zoom = old;
        if band != old {
            let start = if before("pending") == Some(band) { before("since").unwrap_or(now) } else { now };
            if now - start >= 4000. {
                zoom = band;
            } else {
                pending = Some(band);
                since = start;
            }
        }
    }
    let near = get("ahead").is_some_and(|metres| metres < (speed * 10.).max(200.));
    let near_at = if near { Some(now) } else { before("near") };
    let shown = if near_at.is_some_and(|t| now - t <= 3000.) { zoom.max(16.5) } else { zoom };

    let state = obj(vec![
        ("bearing", num(round(bearing, 2))),
        ("zoom", num(zoom)),
        ("pending", pending.and_then(num)),
        ("since", pending.and(num(since))),
        ("near", near_at.and_then(num)),
        ("at", num(now)),
    ]);
    Ok(obj(vec![("bearing", num(round(bearing, 2))), ("zoom", num(shown)), ("state", Some(state))]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn step(text: &str) -> Value {
        follow(&parse(text.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn corridor_keeps_the_start_first() {
        let route = [[51.48, -3.18], [51.48, -3.0], [51.49, -2.8]];
        let squares = corridor(&route).unwrap();
        let first = squares.iter().find(|s| s[0] == 14).unwrap();
        let last = squares.iter().rfind(|s| s[0] == 14).unwrap();
        assert!(first[1] < last[1]);
        assert!(squares.iter().all(|s| [10, 12, 14, 15].contains(&s[0])));
    }

    #[test]
    fn follow_turns_slowly_and_ignores_small_changes() {
        let a = step(r#"{"now":1000,"speed":10,"course":90,"mode":"drive"}"#);
        assert_eq!(field(&a, "bearing").and_then(Value::num), Some(90.));
        let state = crate::json::write(field(&a, "state").unwrap());
        let b = step(&format!(r#"{{"now":2000,"speed":10,"course":92,"state":{state}}}"#));
        assert_eq!(field(&b, "bearing").and_then(Value::num), Some(90.));
        let c = step(&format!(r#"{{"now":2500,"speed":10,"course":270,"state":{state}}}"#));
        assert!(field(&c, "bearing").and_then(Value::num).unwrap() <= 135.1);
    }
}
