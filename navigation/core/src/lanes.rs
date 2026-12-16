//! Lane diagrams from the gateway's optional `lane_guidance`. Ported from
//! `decodeLanes` and `isLaneGuidance` in src/lanes.ts and `preferred` in
//! docs/lanes.js, which remain the oracles.

use crate::json::{num, obj, Value};

/// The arrows a lane can carry, in Valhalla's words.
const DIRECTIONS: [&str; 8] = ["sharp left", "left", "slight left", "straight", "slight right", "right", "sharp right", "uturn"];

/// One lane, counted from the left.
#[derive(Debug, Clone, PartialEq)]
pub struct Lane {
    /// Empty when the router gives no arrow for a lane outside the route.
    pub directions: Vec<&'static str>,
    /// The router prefers this lane for the route ahead.
    pub active: bool,
    /// The direction to follow from this lane; absent for lanes outside the route.
    pub selected: Option<&'static str>,
}

/// The lanes immediately before one point of the road shape.
#[derive(Debug, Clone, PartialEq)]
pub struct Junction {
    /// Index of the junction on the route's road shape.
    pub index: usize,
    pub lanes: Vec<Lane>,
}

fn direction(value: &Value) -> Option<&'static str> {
    let text = value.str()?;
    DIRECTIONS.iter().copied().find(|d| *d == text)
}

/// A lane's arrows: an array of known, distinct directions.
fn arrows(value: Option<&Value>) -> Option<Vec<&'static str>> {
    let items = value?.arr()?;
    if items.len() > DIRECTIONS.len() {
        return None;
    }
    let mut out: Vec<&'static str> = Vec::with_capacity(items.len());
    for item in items {
        let d = direction(item)?;
        if out.contains(&d) {
            return None;
        }
        out.push(d);
    }
    Some(out)
}

/// `validLanes`: two to twelve lanes, a chosen direction only on lanes of the
/// route and among their arrows, and at least one preferred lane.
fn valid_set(lanes: &[Lane]) -> bool {
    (2..=12).contains(&lanes.len())
        && lanes.iter().all(|l| match l.selected {
            None => !l.active,
            Some(s) => l.directions.contains(&s),
        })
        && lanes.iter().any(|l| l.active)
}

/// A whole number, as `Number.isInteger` judges it.
fn integer(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::num).filter(|n| n.is_finite() && n.fract() == 0.)
}

/// One lane of the router's extension. `None` drops the whole junction:
/// dropping one lane would shift the numbers of the lanes after it.
fn router_lane(raw: &Value) -> Option<Lane> {
    let valid = raw.get("valid")?.bool()?;
    let active_raw = raw.get("active");
    if active_raw.is_some_and(Value::truthy) && !valid {
        return None;
    }
    // Present, even as null, is not absent: the planner compares with undefined.
    let indication = raw.get("valid_indication");
    if valid != indication.is_some() {
        return None;
    }
    let active = active_raw?.bool()?;
    let directions = arrows(raw.get("indications"))?;
    let selected = match indication {
        Some(v) => Some(direction(v)?),
        None => None,
    };
    Some(Lane { directions, active, selected })
}

/// Read the gateway's lane rows against the decoded road shape (latitude
/// first). Each row must sit exactly on its point of the shape; both sides
/// are correctly rounded from the same six decimals, as in the planner.
/// Returns no junctions when the extension is absent or damaged.
pub fn decode(raw: Option<&Value>, path: &[[f64; 2]]) -> Vec<Junction> {
    let Some(rows) = raw.and_then(Value::arr) else { return Vec::new() };
    if rows.is_empty() || rows.len() > 2048 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut previous = 0.;
    for row in rows {
        let Some(index) = integer(row.get("geometry_index")) else { return Vec::new() };
        if index <= previous || index >= path.len() as f64 - 1. {
            return Vec::new();
        }
        previous = index;
        let index = index as usize;
        let [lat, lon] = path[index];
        let placed = match row.get("location").and_then(Value::arr) {
            Some([x, y]) => x.num() == Some(lon) && y.num() == Some(lat),
            _ => false,
        };
        if !placed {
            continue;
        }
        let Some(items) = row.get("lanes").and_then(Value::arr).filter(|l| (2..=12).contains(&l.len())) else { continue };
        let lanes: Option<Vec<Lane>> = items.iter().map(router_lane).collect();
        if let Some(lanes) = lanes.filter(|l| valid_set(l)) {
            out.push(Junction { index, lanes });
        }
    }
    out
}

/// One saved lane, `{directions, active, selected?}`.
fn saved_lane(raw: &Value) -> Option<Lane> {
    let active = raw.get("active")?.bool()?;
    let directions = arrows(raw.get("directions"))?;
    let selected = match raw.get("selected") {
        Some(v) => Some(direction(v)?),
        None => None,
    };
    Some(Lane { directions, active, selected })
}

/// `isLaneGuidance`: a complete set of saved diagrams for a shape of `points`
/// points. Any fault refuses the whole set, as the planner refuses the journey.
pub fn read_saved(value: &Value, points: usize) -> Option<Vec<Junction>> {
    let rows = value.arr()?;
    if points <= 2 || rows.is_empty() || rows.len() > 2048 {
        return None;
    }
    let mut out: Vec<Junction> = Vec::with_capacity(rows.len());
    for row in rows {
        let index = integer(row.get("index"))?;
        let previous = out.last().map_or(0., |j| j.index as f64);
        if index <= previous || index >= points as f64 - 1. {
            return None;
        }
        let lanes: Vec<Lane> = row.get("lanes")?.arr()?.iter().map(saved_lane).collect::<Option<_>>()?;
        if !valid_set(&lanes) {
            return None;
        }
        out.push(Junction { index: index as usize, lanes });
    }
    Some(out)
}

pub fn lane_json(lane: &Lane) -> Value {
    obj(vec![
        ("directions", Some(Value::Arr(lane.directions.iter().map(|d| Value::Str(d.to_string())).collect()))),
        ("active", Some(Value::Bool(lane.active))),
        ("selected", lane.selected.map(|s| Value::Str(s.to_string()))),
    ])
}

/// The saved form, `{index, lanes}`.
pub fn junctions_json(junctions: &[Junction]) -> Value {
    Value::Arr(
        junctions
            .iter()
            .map(|j| {
                obj(vec![
                    ("index", num(j.index as f64)),
                    ("lanes", Some(Value::Arr(j.lanes.iter().map(lane_json).collect()))),
                ])
            })
            .collect(),
    )
}

/// `preferred`: the preferred lanes counted from the left, grouped, such as
/// "Lane 3 of 3" or "Lanes 1–2, 4 of 4".
pub fn preferred(lanes: &[Lane]) -> String {
    let mut numbers = Vec::new();
    let mut i = 0;
    while i < lanes.len() {
        if lanes[i].active {
            let start = i + 1;
            while lanes.get(i + 1).is_some_and(|l| l.active) {
                i += 1;
            }
            numbers.push(if start == i + 1 { start.to_string() } else { format!("{start}–{}", i + 1) });
        }
        i += 1;
    }
    let one = lanes.iter().filter(|l| l.active).count() == 1;
    format!("{} {} of {}", if one { "Lane" } else { "Lanes" }, numbers.join(", "), lanes.len())
}

/// Every lane in words, from left to right, as the planner labels its diagram
/// for screen readers.
pub fn described(lanes: &[Lane]) -> String {
    let parts: Vec<String> = lanes
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let choice = if l.active {
                "preferred"
            } else if l.selected.is_some() {
                "also possible"
            } else {
                "outside route"
            };
            let way = l.selected.map(str::to_string).unwrap_or_else(|| {
                if l.directions.is_empty() {
                    "unmarked".to_string()
                } else {
                    l.directions.join(" or ")
                }
            });
            format!("Lane {} {choice} {way}", i + 1)
        })
        .collect();
    format!("From left to right. {}", parts.join(". "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    const PATH: [[f64; 2]; 4] = [[51.4821, -3.1811], [51.483621, -3.18003], [51.483675, -3.180127], [51.4643, -3.1632]];

    fn rows(text: &str) -> Vec<Junction> {
        decode(Some(&parse(text.as_bytes()).unwrap()), &PATH)
    }

    const RIGHT: &str = r#"[{"indications":["straight"],"active":false,"valid":false},{"indications":["straight","right"],"active":true,"valid":true,"valid_indication":"right"}]"#;

    #[test]
    fn reads_a_junction_on_the_shape() {
        let got = rows(&format!(r#"[{{"geometry_index":1,"location":[-3.18003,51.483621],"lanes":{RIGHT}}}]"#));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].index, 1);
        assert_eq!(got[0].lanes[1], Lane { directions: vec!["straight", "right"], active: true, selected: Some("right") });
        assert_eq!(preferred(&got[0].lanes), "Lane 2 of 2");
        assert_eq!(described(&got[0].lanes), "From left to right. Lane 1 outside route straight. Lane 2 preferred right");
    }

    #[test]
    fn skips_a_row_off_the_shape_and_refuses_a_bad_order() {
        let off = format!(r#"[{{"geometry_index":1,"location":[-3.18004,51.483621],"lanes":{RIGHT}}},{{"geometry_index":2,"location":[-3.180127,51.483675],"lanes":{RIGHT}}}]"#);
        assert_eq!(rows(&off).iter().map(|j| j.index).collect::<Vec<_>>(), vec![2]);
        let back = format!(r#"[{{"geometry_index":2,"location":[-3.180127,51.483675],"lanes":{RIGHT}}},{{"geometry_index":1,"location":[-3.18003,51.483621],"lanes":{RIGHT}}}]"#);
        assert!(rows(&back).is_empty(), "Out of order refuses every row");
        let last = format!(r#"[{{"geometry_index":3,"location":[-3.1632,51.4643],"lanes":{RIGHT}}}]"#);
        assert!(rows(&last).is_empty(), "The final point has no approach");
    }

    #[test]
    fn drops_a_junction_with_any_doubtful_lane() {
        for lane in [
            r#"{"indications":["left"],"active":true,"valid":false}"#,
            r#"{"indications":["left"],"active":false,"valid":true}"#,
            r#"{"indications":["left"],"active":false,"valid":false,"valid_indication":null}"#,
            r#"{"indications":["left","left"],"active":false,"valid":false}"#,
            r#"{"indications":["merge"],"active":false,"valid":false}"#,
            r#"{"indications":["left"],"active":1,"valid":true,"valid_indication":"left"}"#,
            r#"{"indications":["left"],"active":false,"valid":true,"valid_indication":"right"}"#,
        ] {
            let text = format!(r#"[{{"geometry_index":1,"location":[-3.18003,51.483621],"lanes":[{lane},{{"indications":["right"],"active":true,"valid":true,"valid_indication":"right"}}]}}]"#);
            assert!(rows(&text).is_empty(), "{lane}");
        }
    }

    #[test]
    fn saved_sets_round_trip_and_refuse_faults() {
        let got = rows(&format!(r#"[{{"geometry_index":1,"location":[-3.18003,51.483621],"lanes":{RIGHT}}}]"#));
        let saved = junctions_json(&got);
        assert_eq!(read_saved(&saved, PATH.len()), Some(got));
        for bad in [
            r#"[]"#,
            r#"[{"index":0,"lanes":[{"directions":[],"active":false},{"directions":["right"],"active":true,"selected":"right"}]}]"#,
            r#"[{"index":1,"lanes":[{"directions":[],"active":false},{"directions":["right"],"active":true}]}]"#,
            r#"[{"index":1,"lanes":[{"directions":[],"active":false,"selected":null},{"directions":["right"],"active":true,"selected":"right"}]}]"#,
        ] {
            assert_eq!(read_saved(&parse(bad.as_bytes()).unwrap(), PATH.len()), None, "{bad}");
        }
    }

    #[test]
    fn groups_preferred_lanes() {
        let lane = |active: bool| Lane { directions: vec!["straight"], active, selected: active.then_some("straight") };
        let set: Vec<Lane> = [true, true, false, true].into_iter().map(lane).collect();
        assert_eq!(preferred(&set), "Lanes 1–2, 4 of 4");
    }
}
