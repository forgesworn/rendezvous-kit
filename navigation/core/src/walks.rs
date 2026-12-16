//! First and final walks (docs/approach.js). A drive or cycle whose road
//! starts or ends 15-500 m from a pin may add one consented walking request
//! between that pin and the road's end. The walk is accepted only when it meets
//! both points, is saved inside the journey without the pin, and is checked
//! again on restore against the saved gap. Guidance then follows one stage at
//! a time: first walk, road, final walk.

use crate::geo::distance;
use crate::guide::{Guide, Journey};
use crate::json::{num, text, Value};
use crate::route::{decode_routes, journey_json, Mode, Point, Request, Route};

/// One part of a journey, in travel order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    FirstWalk,
    Road,
    Walk,
}

impl Stage {
    pub fn from_code(code: u32) -> Option<Stage> {
        match code {
            0 => Some(Stage::FirstWalk),
            1 => Some(Stage::Road),
            2 => Some(Stage::Walk),
            _ => None,
        }
    }
    /// The saved journey's field for a walk, and the stage's name to hosts.
    pub fn key(self) -> &'static str {
        match self {
            Stage::FirstWalk => "firstWalk",
            Stage::Road => "road",
            Stage::Walk => "walk",
        }
    }
}

fn eligible(mode: Mode, gap: Option<u32>) -> Option<u32> {
    gap.filter(|g| matches!(mode, Mode::Drive | Mode::Cycle) && (15..=500).contains(g))
}

fn valid(lat: f64, lon: f64) -> bool {
    lat.is_finite() && lat.abs() <= 90. && lon.is_finite() && lon.abs() <= 180.
}

/// The road's gap and end point for a walking stage.
fn connection(stage: Stage, start_gap: Option<u32>, end_gap: Option<u32>, path: &[[f64; 2]]) -> Option<(Option<u32>, [f64; 2], bool)> {
    match stage {
        Stage::FirstWalk => Some((start_gap, *path.first()?, true)),
        Stage::Walk => Some((end_gap, *path.last()?, false)),
        Stage::Road => None,
    }
}

/// walkingRequest: exactly one walk in travel order, between the plan's own
/// pin and the road's end. Never inferred from a distance; `checked` is true
/// once the stage has a walk.
pub fn walk_request(road: &Route, mode: Mode, pins: &Request, stage: Stage, checked: bool) -> Option<Request> {
    let gaps = |g: u32| (g > 0).then_some(g);
    let (gap, [lat, lon], first) = connection(stage, gaps(road.start_gap), gaps(road.end_gap), &road.path)?;
    let pin = if first { pins.from } else { pins.to };
    let gap = eligible(mode, gap)?;
    if checked || !valid(pin.lat, pin.lon) || !valid(lat, lon) {
        return None;
    }
    let metres = distance(lat, lon, pin.lat, pin.lon);
    if metres <= 15. || metres > 500. || metres.round() != gap as f64 {
        return None;
    }
    let point = Point { lat, lon };
    let (from, to) = if first { (pin, point) } else { (point, pin) };
    Some(Request { from, to, mode: Mode::Walk, avoid: Vec::new(), alternates: false })
}

/// A checked walk in the saved format: journeyFor plus the router's own
/// length and time.
pub fn walk_json(walk: &Route, name: &str) -> Value {
    let mut value = journey_json(walk, name, Mode::Walk, &[]);
    if let Value::Obj(fields) = &mut value {
        fields.push(("distanceKm".into(), Value::Num(walk.km)));
        fields.push(("durationMinutes".into(), Value::Num(walk.seconds / 60.)));
    }
    value
}

/// The road journey with any checked walks, as the planner saves it.
pub fn trip_json(road: &Route, name: &str, mode: Mode, avoid: &[String], walks: [Option<&Route>; 2]) -> Value {
    let mut value = journey_json(road, name, mode, avoid);
    if let Value::Obj(fields) = &mut value {
        for (stage, walk) in [(Stage::FirstWalk, walks[0]), (Stage::Walk, walks[1])] {
            if let Some(walk) = walk {
                fields.push((stage.key().into(), walk_json(walk, name)));
            }
        }
    }
    value
}

/// checkedWalk: decode the router's answer to `walk_request` and accept it
/// only as prepareWalk would on the journey it joins.
#[allow(clippy::too_many_arguments)]
pub fn check_walk(
    road: &Route,
    mode: Mode,
    avoid: &[String],
    pins: &Request,
    stage: Stage,
    walks: [Option<&Route>; 2],
    response: &Value,
) -> Result<Route, &'static str> {
    let checked = match stage {
        Stage::FirstWalk => walks[0].is_some(),
        Stage::Walk => walks[1].is_some(),
        Stage::Road => true,
    };
    let request = walk_request(road, mode, pins, stage, checked).ok_or("No walk requested")?;
    let walk = decode_routes(response, &request)?.into_iter().next().ok_or("Invalid Valhalla trip")?;
    let mut both = walks;
    both[if stage == Stage::FirstWalk { 0 } else { 1 }] = Some(&walk);
    read_trip(&trip_json(road, "Route", mode, avoid, both))?;
    Ok(walk)
}

/// A walking stage ready to follow, with the router's length and time.
pub struct Walk {
    pub guide: Guide,
    pub km: f64,
    pub minutes: f64,
}

/// prepareWalk: recheck a saved walk against the road it joins. The pin is
/// not saved, so the walk's far end must lie the saved gap from the road's
/// end, give or take 15.5 m.
fn read_walk(value: &Value, road: &Journey, stage: Stage) -> Result<Option<Walk>, &'static str> {
    let Some(walk) = value.get(stage.key()) else { return Ok(None) };
    let invalid = "Invalid walking stage";
    let (gap, point, first) = connection(stage, road.start_gap, road.end_gap, &road.path).ok_or(invalid)?;
    let gap = eligible(road.mode, gap).ok_or(invalid)?;
    let positive = |key: &str| walk.get(key).and_then(Value::num).filter(|n| n.is_finite() && *n > 0.);
    let (Some(km), Some(minutes)) = (positive("distanceKm"), positive("durationMinutes")) else { return Err(invalid) };
    // Presence counts, even as null: a nested stage or a gap of its own refuses.
    if !walk.is_obj()
        || ["walk", "firstWalk", "startGap", "endGap"].iter().any(|key| walk.get(key).is_some())
        || walk.get("mode").and_then(Value::str) != Some("walk")
        || walk.get("name").and_then(Value::str) != Some(road.name.as_str())
    {
        return Err(invalid);
    }
    let guide = Guide::new(Journey::read(walk)?)?;
    let path = &guide.journey.path;
    let (near, far) = if first { (path[path.len() - 1], path[0]) } else { (path[0], path[path.len() - 1]) };
    if guide.journey.steps.iter().any(|s| s.ferry)
        || distance(point[0], point[1], near[0], near[1]) > 15.
        || (distance(point[0], point[1], far[0], far[1]) - gap as f64).abs() > 15.5
    {
        return Err("Disconnected walking stage");
    }
    Ok(Some(Walk { guide, km, minutes }))
}

/// A saved journey with every stage checked, as openJourney prepares it.
pub struct Trip {
    pub road: Guide,
    pub first_walk: Option<Walk>,
    pub walk: Option<Walk>,
}

/// Validate the road, then the first walk, then the final walk, in the
/// planner's order, so the first error is the planner's.
pub fn read_trip(value: &Value) -> Result<Trip, &'static str> {
    let road = Guide::new(Journey::read(value)?)?;
    let first_walk = read_walk(value, &road.journey, Stage::FirstWalk)?;
    let walk = read_walk(value, &road.journey, Stage::Walk)?;
    Ok(Trip { road, first_walk, walk })
}

impl Trip {
    pub fn stages(&self) -> Vec<Stage> {
        [
            self.first_walk.as_ref().map(|_| Stage::FirstWalk),
            Some(Stage::Road),
            self.walk.as_ref().map(|_| Stage::Walk),
        ]
        .into_iter()
        .flatten()
        .collect()
    }
    pub fn guide(&self, stage: Stage) -> Option<&Guide> {
        match stage {
            Stage::FirstWalk => self.first_walk.as_ref().map(|w| &w.guide),
            Stage::Road => Some(&self.road),
            Stage::Walk => self.walk.as_ref().map(|w| &w.guide),
        }
    }
    pub fn guide_mut(&mut self, stage: Stage) -> Option<&mut Guide> {
        match stage {
            Stage::FirstWalk => self.first_walk.as_mut().map(|w| &mut w.guide),
            Stage::Road => Some(&mut self.road),
            Stage::Walk => self.walk.as_mut().map(|w| &mut w.guide),
        }
    }
    pub fn set_guide(&mut self, stage: Stage, guide: Guide) {
        match stage {
            Stage::FirstWalk => {
                if let Some(w) = self.first_walk.as_mut() {
                    w.guide = guide
                }
            }
            Stage::Road => self.road = guide,
            Stage::Walk => {
                if let Some(w) = self.walk.as_mut() {
                    w.guide = guide
                }
            }
        }
    }
    /// Where a new route for this stage must still end: the next stage's
    /// start (recovery's `join`), if there is one.
    pub fn join(&self, stage: Stage) -> Option<[f64; 2]> {
        match stage {
            Stage::FirstWalk => self.road.journey.path.first().copied(),
            Stage::Road => self.walk.as_ref().and_then(|w| w.guide.journey.path.first().copied()),
            Stage::Walk => None,
        }
    }
}

/// JavaScript's `x.toFixed(1)` for positive x below 1e15: the nearer tenth,
/// the larger on an exact tie (Rust's formatter rounds ties to even).
fn to_fixed1(x: f64) -> String {
    let exact = format!("{x:.60}");
    let (whole, fraction) = exact.split_once('.').unwrap_or((&exact, "0"));
    let digits = fraction.as_bytes();
    let mut tenths: u64 = whole.parse::<u64>().unwrap_or(0) * 10 + u64::from(digits[0] - b'0');
    if digits.get(1).is_some_and(|d| *d >= b'5') {
        tenths += 1;
    }
    format!("{}.{}", tenths / 10, tenths % 10)
}

/// walkTime: whole minutes reserved for a walk.
pub fn walk_time(minutes: f64) -> f64 {
    minutes.ceil()
}

/// walkNote: "First walk · 148 m · 3 min".
pub fn walk_note(km: f64, minutes: f64, stage: Stage) -> String {
    let length = if km >= 1. { to_fixed1(km) + " km" } else { format!("{}", (km * 1000.).round()) + " m" };
    let label = if stage == Stage::FirstWalk { "First walk · " } else { "Final walk · " };
    format!("{label}{length} · {} min", walk_time(minutes))
}

/// The walk notes, minutes and km for a road with up to two checked walks,
/// and the gaps still unchecked (walkingNotes, walkingMinutes, walkingKm,
/// remainingGaps).
pub fn walk_fields(walks: [Option<(f64, f64)>; 2], gaps: [u32; 2]) -> Vec<(&'static str, Option<Value>)> {
    let notes: Vec<String> = [(walks[0], Stage::FirstWalk), (walks[1], Stage::Walk)]
        .iter()
        .filter_map(|(w, stage)| w.map(|(km, minutes)| walk_note(km, minutes, *stage)))
        .collect();
    let minutes: f64 = walks.iter().flatten().map(|(_, m)| walk_time(*m)).sum();
    let km: f64 = walks.iter().flatten().map(|(k, _)| *k).sum();
    let any = walks.iter().any(Option::is_some);
    vec![
        ("walks", any.then(|| Value::Str(notes.join(" · ")))),
        ("walkMinutes", any.then_some(Value::Num(minutes))),
        ("walkKm", any.then_some(Value::Num(km))),
        (
            "gaps",
            Some(Value::Arr(vec![
                Value::Num(if walks[0].is_some() { 0. } else { gaps[0] as f64 }),
                Value::Num(if walks[1].is_some() { 0. } else { gaps[1] as f64 }),
            ])),
        ),
    ]
}

fn mode_label(mode: Mode) -> &'static str {
    match mode {
        Mode::Walk => "Walk",
        Mode::Cycle => "Cycle",
        Mode::Drive => "Drive",
    }
}

/// What a guidance session needs to show its place in the journey: the stage,
/// every stage in order, the next one's button, the note for a stage that ends
/// short of the destination, and the walks' notes and totals.
pub fn stage_fields(trip: &Trip, stage: Stage, rerouted: bool) -> Vec<(&'static str, Option<Value>)> {
    let stages = trip.stages();
    let next = match stage {
        Stage::FirstWalk => Some(format!("Next · {}", mode_label(trip.road.journey.mode))),
        Stage::Road if trip.walk.is_some() => Some("Next · Final walk".to_string()),
        _ => None,
    };
    let end_note = match stage {
        Stage::FirstWalk => {
            Some(format!("First walk ends here. Check access, then select {} when ready.", mode_label(trip.road.journey.mode)))
        }
        Stage::Road => trip.walk.as_ref().map(|w| {
            format!("Road route ends here. Once stopped, select Final walk for the last {} min. Check access.", walk_time(w.minutes))
        }),
        Stage::Walk => None,
    };
    let walks = [trip.first_walk.as_ref().map(|w| (w.km, w.minutes)), trip.walk.as_ref().map(|w| (w.km, w.minutes))];
    let road = &trip.road.journey;
    let mut fields = vec![
        ("stage", text(stage.key())),
        ("stages", Some(Value::Arr(stages.iter().map(|s| Value::Str(s.key().into())).collect()))),
        ("next", next.map(Value::Str)),
        ("endNote", end_note.map(Value::Str)),
        ("rerouted", rerouted.then_some(Value::Bool(true))),
    ];
    let walk_minutes: f64 = walks.iter().flatten().map(|(_, m)| walk_time(*m)).sum();
    fields.extend(
        walk_fields(walks, [road.start_gap.unwrap_or(0), road.end_gap.unwrap_or(0)])
            .into_iter()
            .filter(|(k, _)| *k != "walkKm"),
    );
    fields.push(("tripMinutes", num(trip.road.total_minutes() + walk_minutes)));
    fields
}

/// A new route for one stage: from `here` to the stage's original end, by the
/// stage's own mode, avoiding the same roads (recovery's newRoad request).
pub fn reroute_request(trip: &Trip, stage: Stage, end: [f64; 2], here: Point) -> Request {
    let journey = &trip.guide(stage).unwrap_or(&trip.road).journey;
    Request {
        from: here,
        to: Point { lat: end[0], lon: end[1] },
        mode: journey.mode,
        avoid: if stage == Stage::Road { trip.road.journey.avoid.clone() } else { Vec::new() },
        alternates: false,
    }
}

/// recovery's newRoad acceptance: a replacement must start within 35 m of
/// the position sent, end within 50 m of the stage's original end, and, when
/// another stage follows, within 15 m of its start.
pub fn replacement(trip: &Trip, stage: Stage, end: [f64; 2], request: &Request, response: &Value) -> Result<Guide, &'static str> {
    let current = trip.guide(stage).ok_or("No such stage")?;
    let journey = &current.journey;
    if request.mode != journey.mode {
        return Err("Unknown travel mode");
    }
    let join = trip.join(stage);
    let none = "No suitable replacement";
    for route in decode_routes(response, request).map_err(|_| none)? {
        let avoid = if stage == Stage::Road { trip.road.journey.avoid.clone() } else { Vec::new() };
        let Ok(next) = Journey::read(&journey_json(&route, &journey.name, journey.mode, &avoid)) else { continue };
        let Ok(guide) = Guide::new(next) else { continue };
        let path = &guide.journey.path;
        let (first, last) = (path[0], path[path.len() - 1]);
        if join.is_some_and(|j| distance(last[0], last[1], j[0], j[1]) > 15.)
            || distance(last[0], last[1], end[0], end[1]) > 50.
            || distance(first[0], first[1], request.from.lat, request.from.lon) > 35.
        {
            continue;
        }
        return Ok(guide);
    }
    Err(none)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tenths_round_ties_up_like_javascript() {
        assert_eq!(to_fixed1(1.25), "1.3");
        assert_eq!(to_fixed1(1.35), "1.4"); // 1.350000000000000088... is above the tie
        assert_eq!(to_fixed1(1.05), "1.1"); // 1.0500000000000000444...
        assert_eq!(to_fixed1(2.45), "2.5"); // 2.4500000000000001776...
        assert_eq!(to_fixed1(1.15), "1.1"); // 1.149999999999999911...
        assert_eq!(to_fixed1(9.96), "10.0");
        assert_eq!(to_fixed1(1.0), "1.0");
    }

    #[test]
    fn notes_match_walk_note() {
        assert_eq!(walk_note(0.148, 2.25, Stage::Walk), "Final walk · 148 m · 3 min");
        assert_eq!(walk_note(0.4995, 1.0, Stage::FirstWalk), "First walk · 500 m · 1 min");
        assert_eq!(walk_note(1.25, 15.0, Stage::Walk), "Final walk · 1.3 km · 15 min");
    }
}
