//! Following one saved journey. Ported from prepareGuide in docs/guidance.js,
//! GuidanceCues in src/guidance.ts and spokenTurn in docs/voice.js, which
//! remain the oracles. Positions are consumed one at a time and never kept
//! beyond the last accepted and pending projections.

use crate::geo::{bearing, compass, distance};
use crate::json::{field, flag, js_len, js_trim, num, obj, text, Value};
use crate::lanes::{self, Junction};
use crate::route::{valid_avoid, Mode};
use forgesworn_map::track::{Track, TrackPosition};

const ROUNDABOUT_ENTER: f64 = 26.;

/// One validated manoeuvre.
#[derive(Debug, Clone)]
pub struct Step {
    pub index: usize,
    pub text: String,
    pub speech: Option<String>,
    pub street: Option<String>,
    pub minutes: f64,
    pub kind: Option<u32>,
    pub roundabout_exit: Option<u32>,
    pub ferry: bool,
}

/// A validated journey in the planner's saved format (version 1).
#[derive(Debug, Clone)]
pub struct Journey {
    pub name: String,
    pub mode: Mode,
    pub path: Vec<[f64; 2]>,
    pub steps: Vec<Step>,
    pub start_gap: Option<u32>,
    pub end_gap: Option<u32>,
    /// Lane diagrams along a drive, in order along the road shape.
    pub lanes: Vec<Junction>,
    /// Roads a drive avoids, asked for again on a new route.
    pub avoid: Vec<String>,
}

fn check_turn(step: &Value) -> Result<(), &'static str> {
    let kind = field(step, "type");
    if let Some(kind) = kind {
        match kind.num() {
            Some(t) if t.fract() == 0. && (0. ..=38.).contains(&t) => {}
            _ => return Err("Invalid turn type"),
        }
    }
    if let Some(exit) = field(step, "roundaboutExit") {
        let ok = kind.and_then(Value::num) == Some(ROUNDABOUT_ENTER)
            && exit.num().is_some_and(|n| n.fract() == 0. && (1. ..=99.).contains(&n));
        if !ok {
            return Err("Invalid roundabout exit");
        }
    }
    let Some(sign) = field(step, "sign") else { return Ok(()) };
    let Value::Obj(fields) = sign else { return Err("Invalid sign") };
    for (key, values) in fields {
        if !["exitNumbers", "branches", "towards", "names"].contains(&key.as_str()) {
            return Err("Unknown sign");
        }
        if matches!(values, Value::Null) {
            continue;
        }
        let ok = values.arr().is_some_and(|items| {
            items.len() <= 8
                && items.iter().all(|v| v.str().is_some_and(|s| !js_trim(s).is_empty() && js_len(s) <= 120))
        });
        if !ok {
            return Err("Invalid sign text");
        }
    }
    Ok(())
}

fn optional_text(step: &Value, key: &str, limit: usize, error: &'static str) -> Result<Option<String>, &'static str> {
    match field(step, key) {
        None => Ok(None),
        Some(Value::Str(s)) if js_len(s) <= limit => Ok(Some(s.clone())),
        Some(_) => Err(error),
    }
}

fn gap(value: &Value, key: &str) -> Result<Option<u32>, &'static str> {
    match field(value, key) {
        None => Ok(None),
        Some(v) => match v.num() {
            Some(n) if n.fract() == 0. && (15. ..=500.).contains(&n) => Ok(Some(n as u32)),
            _ => Err("Incomplete journey"),
        },
    }
}

impl Journey {
    /// Validate a saved journey exactly as the planner does before following it.
    pub fn read(value: &Value) -> Result<Journey, &'static str> {
        let incomplete = "Incomplete journey";
        if field(value, "version").and_then(Value::num) != Some(1.) {
            return Err(incomplete);
        }
        let mode = field(value, "mode").and_then(Value::str).and_then(Mode::parse).ok_or(incomplete)?;
        // Marked areas are checked against the road shape in the planner.
        // This core does not yet carry them, so it refuses such journeys.
        if field(value, "detours").is_some() {
            return Err("Marked areas are not supported yet");
        }
        let avoid = match field(value, "avoid") {
            None => Vec::new(),
            Some(avoid) if mode == Mode::Drive && valid_avoid(avoid) => {
                avoid.arr().unwrap_or(&[]).iter().filter_map(|v| v.str().map(str::to_string)).collect()
            }
            Some(_) => return Err(incomplete),
        };
        let start_gap = gap(value, "startGap")?;
        let end_gap = gap(value, "endGap")?;
        let name = field(value, "name").and_then(Value::str).ok_or(incomplete)?;
        if js_trim(name).is_empty() || js_len(name) > 160 {
            return Err(incomplete);
        }
        let raw_path = field(value, "path").and_then(Value::arr).ok_or(incomplete)?;
        let raw_steps = field(value, "steps").and_then(Value::arr).ok_or(incomplete)?;
        if raw_path.len() > 100_000 || raw_steps.len() < 2 || raw_steps.len() > 10_000 {
            return Err(incomplete);
        }
        let index_of = |step: &Value| field(step, "index").and_then(Value::num);
        if index_of(&raw_steps[0]) != Some(0.)
            || index_of(&raw_steps[raw_steps.len() - 1]) != Some(raw_path.len() as f64 - 1.)
        {
            return Err(incomplete);
        }
        // Present, even as null, must be a valid set on a drive (docs/guidance.js).
        let lanes = match value.get("laneGuidance") {
            None => Vec::new(),
            Some(raw) if mode == Mode::Drive => lanes::read_saved(raw, raw_path.len()).ok_or("Invalid lane markings")?,
            Some(_) => return Err("Invalid lane markings"),
        };
        let path = raw_path
            .iter()
            .map(|p| match p.arr() {
                Some([lat, lon]) => match (lat.num(), lon.num()) {
                    (Some(lat), Some(lon)) if lat.is_finite() && lon.is_finite() => Ok([lat, lon]),
                    _ => Err("Invalid road shape"),
                },
                _ => Err("Invalid road shape"),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut steps: Vec<Step> = Vec::with_capacity(raw_steps.len());
        for raw in raw_steps {
            check_turn(raw)?;
            let speech = optional_text(raw, "speech", 500, "Invalid spoken directions")?;
            let street = optional_text(raw, "street", 100, "Invalid street name")?;
            let text = field(raw, "text").and_then(Value::str).filter(|t| !js_trim(t).is_empty() && js_len(t) <= 2000);
            let minutes = field(raw, "minutes").and_then(Value::num).filter(|m| m.is_finite() && (0. ..=1440.).contains(m));
            let index = index_of(raw).filter(|i| i.fract() == 0. && *i >= 0. && *i < path.len() as f64);
            let (Some(text), Some(minutes), Some(index)) = (text, minutes, index) else {
                return Err("Incomplete directions");
            };
            let index = index as usize;
            if steps.last().is_some_and(|prev| index < prev.index) {
                return Err("Incomplete directions");
            }
            steps.push(Step {
                index,
                text: text.to_string(),
                speech,
                street,
                minutes,
                kind: field(raw, "type").and_then(Value::num).map(|t| t as u32),
                roundabout_exit: field(raw, "roundaboutExit").and_then(Value::num).map(|n| n as u32),
                ferry: field(raw, "ferry").is_some_and(Value::truthy),
            });
        }
        Ok(Journey { name: name.to_string(), mode, path, steps, start_gap, end_gap, lanes, avoid })
    }
}

/// Turn timing and deviation detection (GuidanceCues). Holds no coordinates.
#[derive(Debug, Clone)]
pub struct Cues {
    near: f64,
    now: f64,
    state: Option<&'static str>,
    step: i64,
    phase: i32,
    first_away: Option<f64>,
    latest_away: f64,
    reported: bool,
}

/// One-shot prompt and the sustained off-route signal.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cue {
    pub prompt: Option<&'static str>,
    pub deviation: bool,
}

impl Cues {
    pub fn new(mode: Mode) -> Cues {
        let (near, now) = match mode {
            Mode::Walk => (30., 5.),
            Mode::Cycle => (80., 12.),
            Mode::Drive => (200., 30.),
        };
        Cues { near, now, state: None, step: -1, phase: -1, first_away: None, latest_away: 0., reported: false }
    }
    pub fn reset(&mut self) {
        self.state = None;
        self.step = -1;
        self.phase = -1;
        self.first_away = None;
        self.reported = false;
    }
    /// Consume one result. `step` and `until` apply only while following;
    /// `accuracy` only while away. Use consistent sample times in milliseconds.
    pub fn update(&mut self, state: &'static str, step: usize, until: f64, accuracy: f64, time_ms: f64) -> Cue {
        let mut cue = Cue { prompt: None, deviation: false };
        if state != "away" {
            self.first_away = None;
        }
        if state == "following" {
            self.reported = false;
            let phase = if until <= self.now { 2 } else if until <= self.near { 1 } else { 0 };
            if self.state != Some("following") || self.step != step as i64 || phase > self.phase {
                self.phase = phase;
                self.step = step as i64;
                cue.prompt = Some(match phase {
                    2 => "now",
                    1 => "near",
                    _ => "advance",
                });
            }
        } else {
            if self.state != Some(state) {
                cue.prompt = Some(state);
            }
            if state == "away" {
                if accuracy > 30. {
                    self.first_away = None;
                } else {
                    if self.first_away.is_none() || time_ms < self.latest_away || time_ms - self.latest_away > 12000. {
                        self.first_away = Some(time_ms);
                    }
                    self.latest_away = time_ms;
                    if !self.reported && self.first_away.is_some_and(|first| time_ms - first >= 4000.) {
                        self.reported = true;
                        cue.deviation = true;
                    }
                }
            }
        }
        self.state = Some(state);
        cue
    }
}

/// A preview of closely following turns.
#[derive(Debug, Clone, PartialEq)]
pub struct NextTurn {
    pub metres: f64,
    pub text: String,
    pub after: Option<(f64, String)>,
}

/// The result of one position.
#[derive(Debug, Clone)]
pub enum Fix {
    Uncertain,
    Away { offset: f64, point: [f64; 2], direction: &'static str },
    Following {
        arrived: bool,
        step: usize,
        until: f64,
        minutes: f64,
        remaining: f64,
        pos: TrackPosition,
        confirmed: Option<TrackPosition>,
        /// The lane diagram ahead: its order along the route and the metres to it.
        lane: Option<(usize, f64)>,
    },
}

/// Where one lane diagram falls on the route. A diagram can fall anywhere
/// along a long instruction, so it never advances the turn, speech or arrival.
#[derive(Debug, Clone)]
pub struct LanePlace {
    pub step: usize,
    pub at_turn: bool,
    pub metres: f64,
    pub minutes: f64,
}

/// A local turn index for one journey.
pub struct Guide {
    pub journey: Journey,
    track: Track,
    starts: Vec<f64>,
    times: Vec<f64>,
    final_start: f64,
    arrival_zone: f64,
    pub lane_places: Vec<LanePlace>,
    accepted: Option<TrackPosition>,
    pending: Option<TrackPosition>,
    reversing: u32,
    aligned: u32,
    arrival: u8,
    /// What the stage ends at, when it is not the destination: "stop 2" on a
    /// leg of a trip with stops. The countdown to the end names it.
    pub goal: Option<String>,
}

impl Guide {
    pub fn new(journey: Journey) -> Result<Guide, &'static str> {
        let track = Track::new(&journey.path)?;
        let starts: Vec<f64> = journey.steps.iter().map(|s| track.distance_at(s.index).unwrap_or(f64::NAN)).collect();
        let last = starts.len() - 1;
        let final_start = starts.iter().rev().copied().find(|m| *m < track.length_metres()).unwrap_or(f64::NAN);
        let arrival_zone = 16f64.min((track.length_metres() - final_start) / 2.);
        let mut times = vec![0.; starts.len()];
        for i in (0..last).rev() {
            times[i] = times[i + 1] + journey.steps[i].minutes;
        }
        let mut step = 0;
        let lane_places = journey
            .lanes
            .iter()
            .map(|junction| {
                while step < last - 1 && journey.steps[step + 1].index <= junction.index {
                    step += 1
                }
                let metres = track.distance_at(junction.index).unwrap_or(f64::NAN);
                let span = starts[step + 1] - starts[step];
                let share = if span != 0. && !span.is_nan() { journey.steps[step].minutes * (metres - starts[step]) / span } else { 0. };
                LanePlace { step, at_turn: journey.steps[step].index == junction.index, metres, minutes: times[step] - share }
            })
            .collect();
        Ok(Guide {
            journey,
            track,
            starts,
            times,
            final_start,
            arrival_zone,
            lane_places,
            accepted: None,
            pending: None,
            reversing: 0,
            aligned: 0,
            arrival: 0,
            goal: None,
        })
    }

    /// End this stage at stop `stop` of a trip rather than at the destination:
    /// the router's arrival manoeuvre (types 4, 5 and 6, which say "your
    /// destination") names the stop, and the spoken countdown says "Stop 2 in
    /// 40 metres." instead of "Destination in 40 metres.".
    pub fn end_at_stop(&mut self, stop: usize) {
        if let Some(last) = self.journey.steps.last_mut() {
            let text = match last.kind {
                Some(4) => Some(format!("You have arrived at stop {stop}.")),
                Some(5) => Some(format!("Stop {stop} is on the right.")),
                Some(6) => Some(format!("Stop {stop} is on the left.")),
                _ => None,
            };
            if let Some(text) = text {
                last.text = text;
                last.speech = None;
            }
        }
        self.goal = Some(format!("stop {stop}"));
    }

    pub fn length_metres(&self) -> f64 {
        self.track.length_metres()
    }
    pub fn total_minutes(&self) -> f64 {
        self.times[0]
    }
    pub fn start_metres(&self, step: usize) -> f64 {
        self.starts[step]
    }
    /// A point on the planned route, for drawing progress.
    pub fn point_at(&self, metres: f64) -> Option<[f64; 2]> {
        self.track.point_at(metres)
    }

    fn last(&self) -> usize {
        self.starts.len() - 1
    }

    /// Show the following turn early when a short leg can fall between fixes.
    pub fn next_turn(&self, index: usize) -> Option<NextTurn> {
        let last = self.last();
        if index + 1 >= last {
            return None;
        }
        let limit = match self.journey.mode {
            Mode::Walk => 20.,
            Mode::Cycle => 25.,
            Mode::Drive => 50.,
        };
        let metres = self.starts[index + 1] - self.starts[index];
        if metres > limit {
            return None;
        }
        let after = (index + 2 < last && self.starts[index + 2] - self.starts[index] <= limit).then(|| {
            (self.starts[index + 2] - self.starts[index + 1], self.journey.steps[index + 2].text.clone())
        });
        Some(NextTurn { metres, text: self.journey.steps[index + 1].text.clone(), after })
    }

    pub fn reset(&mut self) {
        self.accepted = None;
        self.pending = None;
        self.reversing = 0;
        self.aligned = 0;
        self.arrival = 0;
    }

    /// Consume one fix without retaining a position history.
    pub fn fix(&mut self, lat: f64, lon: f64, accuracy: f64) -> Result<Fix, &'static str> {
        if !accuracy.is_finite() || accuracy < 0. {
            return Err("Invalid accuracy");
        }
        if accuracy > 50. {
            self.reset();
            return Ok(Fix::Uncertain);
        }
        let last = self.last();
        let limit = 35f64.max(accuracy * 1.5);
        let mut pos = self.track.locate([lat, lon], self.accepted.map(|a| a.metres), accuracy)?;
        // A continuity preference helps with turns. Only the closest distance
        // to the entire route can establish a deviation.
        if self.accepted.is_some() && pos.offset_metres > limit {
            pos = self.track.locate([lat, lon], None, 0.)?;
        }
        if pos.offset_metres > limit {
            self.reset();
            let [y, x] = pos.point;
            return Ok(Fix::Away {
                offset: pos.offset_metres,
                point: pos.point,
                direction: compass(bearing(lat, lon, y, x)),
            });
        }
        let starts = &self.starts;
        let tolerance = 20f64.min(2. * accuracy);
        let start_radius = accuracy.min(12.);
        let [s_lat, s_lon] = self.journey.path[0];
        if self.accepted.is_none_or(|a| a.metres == 0.)
            && last > 1
            && pos.metres >= starts[1]
            && distance(lat, lon, s_lat, s_lon) <= start_radius
        {
            let distant = pos.metres > 3. * accuracy || pos.metres >= starts[2];
            if distant || self.pending.is_none() {
                if distant && self.accepted.is_none() {
                    self.accepted = Some(self.track.locate([s_lat, s_lon], Some(0.), accuracy)?);
                }
                self.pending = if distant { None } else { Some(pos) };
                return Ok(Fix::Following {
                    arrived: false,
                    step: 0,
                    until: 0.,
                    minutes: self.times[0],
                    remaining: self.track.length_metres(),
                    pos,
                    confirmed: None,
                    lane: None,
                });
            }
        }
        let departure = self.accepted.is_none() && pos.metres < starts[1] && pos.metres <= start_radius;
        let delta = self.accepted.map_or(0., |a| pos.metres - a.metres);
        let ground = match self.accepted {
            Some(a) if delta.abs() > tolerance / 2. => distance(a.point[0], a.point[1], pos.point[0], pos.point[1]),
            _ => 0.,
        };
        let jump = delta.abs() > tolerance / 2. && delta.abs() > 1.5 * ground;
        let same_arm = self.pending.is_some_and(|p| {
            (pos.metres - p.metres).abs() <= tolerance
                || (pos.metres - p.metres).abs() <= 1.5 * distance(p.point[0], p.point[1], pos.point[0], pos.point[1])
        });
        let backwards = delta < -tolerance;
        self.reversing = if backwards { self.reversing + 1 } else { 0 };
        self.aligned = if backwards && pos.offset_metres <= 1. { self.aligned + 1 } else { 0 };
        let retracing = backwards
            && (self.aligned >= 3
                || self.reversing >= 5
                || self.accepted.is_some_and(|a| ground - a.offset_metres - pos.offset_metres > tolerance));
        // Only a position accepted now can show the lanes ahead of it.
        let fresh = (!jump || same_arm) && (delta >= 0. || retracing);
        if fresh {
            self.accepted = Some(pos);
            self.pending = None;
            self.reversing = 0;
            self.aligned = 0;
        } else {
            self.pending = if jump { Some(pos) } else { None };
        }
        // A short final leg can be narrower than the accuracy radius. Count
        // two actual endpoint matches.
        let short_finish = self.final_start > 0. && self.arrival_zone < accuracy.min(16.);
        let [e_lat, e_lon] = self.journey.path[self.journey.path.len() - 1];
        let near_end = accuracy <= 20.
            && pos.offset_metres < 16.
            && pos.metres > self.final_start
            && (!short_finish || distance(lat, lon, e_lat, e_lon) <= 16f64.min(accuracy));
        let hit = near_end && pos.remaining_metres < self.arrival_zone;
        let arrived = hit && self.arrival > 0 && (!jump || same_arm);
        self.arrival = if hit {
            1
        } else if self.arrival == 1 && short_finish && near_end {
            2
        } else {
            0
        };
        let accepted = self.accepted.ok_or("Lost progress")?;
        let progress = accepted.metres;
        let (mut lo, mut hi) = (0, last);
        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            if starts[mid] <= progress {
                lo = mid
            } else {
                hi = mid
            }
        }
        let span = starts[hi] - starts[lo];
        let until = (starts[hi] - progress).max(0.);
        let minutes = self.times[hi] + if span != 0. { self.journey.steps[lo].minutes * until / span } else { 0. };
        // Retain a turn at the junction itself, with a short grace distance.
        let at_turn = lo > 0 && progress - starts[lo] <= 3f64.min(span / 4.);
        let starting = departure || progress < 8f64.min(starts[1] / 2.);
        let step = if starting {
            0
        } else if at_turn {
            lo
        } else {
            hi
        };
        let lane = if !arrived && !starting && !at_turn && fresh { self.approaching(&pos, accuracy) } else { None };
        Ok(Fix::Following {
            arrived,
            step,
            until: if step == hi { until } else { 0. },
            minutes,
            remaining: self.track.length_metres() - progress,
            pos,
            confirmed: Some(accepted),
            lane,
        })
    }

    /// The next lane diagram within 400 m, once the turn before it is behind
    /// and the position is clear of it (`approaching` in docs/guidance.js).
    fn approaching(&self, pos: &TrackPosition, accuracy: f64) -> Option<(usize, f64)> {
        if self.lane_places.is_empty() || accuracy > 20. || pos.offset_metres > 15. {
            return None;
        }
        let lo = self.lane_places.partition_point(|l| l.metres <= pos.metres);
        let lane = self.lane_places.get(lo)?;
        let until = lane.metres - pos.metres;
        let margin = 4f64.max(accuracy).max(pos.offset_metres);
        let before = if lane.at_turn { lane.step - 1 } else { lane.step };
        // Avoid showing the next diagram across a turn or an ambiguous fix.
        if until > 400.
            || until <= margin
            || pos.metres < self.starts[before]
            || (before > 0 && pos.metres - self.starts[before] <= margin)
            || (lo > 0 && pos.metres - self.lane_places[lo - 1].metres <= margin)
        {
            return None;
        }
        Some((lo, until))
    }
}

/// JavaScript `Math.round`, which rounds halves towards positive infinity.
fn js_round(n: f64) -> f64 {
    (n + 0.5).floor()
}

/// Format a number as JavaScript prints `+n.toFixed(1)`. Values here are
/// positive distances, so the decimal rounding matches for display purposes.
fn one_decimal(n: f64) -> String {
    let v = (n * 10.).round() / 10.;
    if v.fract() == 0. {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

/// Spoken prompt for a turn `metres` ahead (spokenTurn in docs/voice.js).
/// `goal` names what the last step reaches when it is not the destination.
pub fn spoken_turn(text: &str, metres: Option<f64>, last: bool, next: Option<&NextTurn>, goal: Option<&str>) -> String {
    let Some(metres) = metres else { return text.to_string() };
    let km = metres >= 1000.;
    let amount = if km { one_decimal(metres / 1000.) } else { format!("{}", js_round(metres) as i64) };
    let units = format!("{}{}", if km { " kilometre" } else { " metre" }, if amount == "1" { "" } else { "s" });
    if last {
        return match goal {
            None if metres > 5. => format!("Destination in {amount}{units}."),
            None => "Near the destination.".into(),
            Some(goal) if metres > 5. => format!("{}{} in {amount}{units}.", goal[..1].to_uppercase(), &goal[1..]),
            Some(goal) => format!("Near {goal}."),
        };
    }
    let turn = if metres > 5. { format!("In {amount}{units}, {text}") } else { text.to_string() };
    let Some(next) = next else { return turn };
    let included = text
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|w| w.eq_ignore_ascii_case("then"))
        .count();
    let extra = |gap: f64, text: &str| {
        let gap = js_round(gap) as i64;
        let after = if gap != 0 { format!("in {gap}{}", if gap == 1 { " metre, " } else { " metres, " }) } else { String::new() };
        format!(" Then {after}{text}")
    };
    let mut out = turn;
    if included == 0 {
        out += &extra(next.metres, &next.text);
    }
    if let Some((gap, text)) = &next.after {
        if included < 2 {
            out += &extra(*gap, text);
        }
    }
    out
}

/// Serialise a fix for the host, with the step text needed for display.
pub fn fix_json(guide: &Guide, fix: &Fix, cue: Cue) -> Value {
    let point = |p: [f64; 2]| Some(Value::Arr(vec![Value::Num(p[0]), Value::Num(p[1])]));
    let prompt = cue.prompt.map(|p| Value::Str(p.to_string()));
    let deviation = cue.deviation.then_some(Value::Bool(true));
    match fix {
        Fix::Uncertain => obj(vec![("state", Some(Value::Str("uncertain".into()))), ("prompt", prompt)]),
        Fix::Away { offset, point: p, direction } => obj(vec![
            ("state", Some(Value::Str("away".into()))),
            ("offset", Some(Value::Num(*offset))),
            ("point", point(*p)),
            ("direction", Some(Value::Str(direction.to_string()))),
            ("prompt", prompt),
            ("deviation", deviation),
        ]),
        Fix::Following { arrived, step, until, minutes, remaining, pos, confirmed, lane } => {
            let s = &guide.journey.steps[*step];
            let last = *step == guide.journey.steps.len() - 1;
            let next = guide.next_turn(*step);
            let ahead = (*step > 0 || *until > 0.).then_some(*until);
            let speech = spoken_turn(s.speech.as_deref().unwrap_or(&s.text), ahead, last, next.as_ref(), guide.goal.as_deref());
            obj(vec![
                ("state", Some(Value::Str(if *arrived { "arrived" } else { "following" }.into()))),
                ("step", Some(Value::Num(*step as f64))),
                ("until", Some(Value::Num(*until))),
                ("minutes", Some(Value::Num(*minutes))),
                ("remaining", Some(Value::Num(*remaining))),
                ("text", Some(Value::Str(s.text.clone()))),
                ("street", s.street.clone().map(Value::Str)),
                ("type", s.kind.map(|k| Value::Num(k as f64))),
                ("roundaboutExit", s.roundabout_exit.map(|k| Value::Num(k as f64))),
                ("speech", Some(Value::Str(speech))),
                (
                    "next",
                    next.map(|n| {
                        obj(vec![
                            ("metres", Some(Value::Num(n.metres))),
                            ("text", Some(Value::Str(n.text))),
                            (
                                "after",
                                n.after.map(|(m, t)| obj(vec![("metres", Some(Value::Num(m))), ("text", Some(Value::Str(t)))])),
                            ),
                        ])
                    }),
                ),
                ("point", point(pos.point)),
                ("offset", Some(Value::Num(pos.offset_metres))),
                ("progress", confirmed.map(|c| Value::Num(c.metres))),
                ("prompt", prompt),
                ("lane", lane.map(|(order, until)| lane_json(guide, order, until))),
            ])
        }
    }
}

/// The lane diagram ahead, with the planner's fields and the words to show.
fn lane_json(guide: &Guide, order: usize, until: f64) -> Value {
    let junction = &guide.journey.lanes[order];
    let place = &guide.lane_places[order];
    obj(vec![
        ("index", num(junction.index as f64)),
        ("lanes", Some(Value::Arr(junction.lanes.iter().map(lanes::lane_json).collect()))),
        ("order", num(order as f64)),
        ("count", num(guide.journey.lanes.len() as f64)),
        ("step", num(place.step as f64)),
        ("atTurn", flag(place.at_turn)),
        ("metres", num(place.metres)),
        ("minutes", num(place.minutes)),
        ("until", num(until)),
        ("choice", text(&lanes::preferred(&junction.lanes))),
        ("described", text(&lanes::described(&junction.lanes))),
    ])
}

/// Feed a fix's state to the cue tracker as the planner does.
pub fn cue_for(cues: &mut Cues, fix: &Fix, accuracy: f64, time_ms: f64) -> Cue {
    match fix {
        Fix::Uncertain => cues.update("uncertain", 0, 0., accuracy, time_ms),
        Fix::Away { .. } => cues.update("away", 0, 0., accuracy, time_ms),
        Fix::Following { arrived: true, .. } => cues.update("arrived", 0, 0., accuracy, time_ms),
        Fix::Following { step, until, .. } => cues.update("following", *step, *until, accuracy, time_ms),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn journey() -> Journey {
        // A straight 2.2 km road north with two turns, at roughly 0.001° per 111 m.
        let text = r#"{"version":1,"name":"Castle","mode":"drive","path":[[51.48,-3.18],[51.49,-3.18],[51.50,-3.18]],
          "steps":[{"index":0,"text":"Drive north.","minutes":1},{"index":1,"text":"Continue.","minutes":1,"street":"High Street"},
          {"index":2,"text":"You have arrived.","minutes":0,"type":4}]}"#;
        Journey::read(&parse(text.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn validates_like_prepare_guide() {
        let base = r#"{"version":1,"name":"X","mode":"walk","path":[[51.48,-3.18],[51.49,-3.18]],"steps":[{"index":0,"text":"Go","minutes":1},{"index":1,"text":"Arrive","minutes":0}]}"#;
        assert!(Journey::read(&parse(base.as_bytes()).unwrap()).is_ok());
        for (from, to) in [
            (r#""version":1"#, r#""version":2"#),
            (r#""name":"X""#, r#""name":" ""#),
            (r#""mode":"walk""#, r#""mode":"fly""#),
            (r#""index":1,"#, r#""index":0,"#),
            (r#""minutes":0"#, r#""minutes":-1"#),
            (r#""text":"Go""#, r#""text":"""#),
            (r#""mode":"walk""#, r#""mode":"walk","avoid":["tolls"]"#),
            (r#""mode":"walk""#, r#""mode":"walk","startGap":10"#),
            (r#""minutes":1}"#, r#""minutes":1,"roundaboutExit":2}"#),
            (r#""minutes":1}"#, r#""minutes":1,"sign":{"towards":[""]}}"#),
        ] {
            let bad = base.replacen(from, to, 1);
            assert!(Journey::read(&parse(bad.as_bytes()).unwrap()).is_err(), "{bad}");
        }
    }

    #[test]
    fn follows_and_arrives() {
        let mut guide = Guide::new(journey()).unwrap();
        let mut cues = Cues::new(Mode::Drive);
        let mut seen = Vec::new();
        for (i, lat) in [51.4801, 51.483, 51.487, 51.489, 51.4905, 51.495, 51.4999, 51.49999].iter().enumerate() {
            let fix = guide.fix(*lat, -3.18, 5.).unwrap();
            let cue = cue_for(&mut cues, &fix, 5., i as f64 * 1000.);
            if let Fix::Following { arrived, step, .. } = fix {
                seen.push((step, arrived, cue.prompt));
            } else {
                panic!("unexpected {fix:?}");
            }
        }
        // The step is the next manoeuvre: "Continue" until the first junction.
        assert_eq!(seen.first().unwrap().0, 1);
        assert!(seen.iter().any(|(step, _, _)| *step == 2));
        assert!(seen.last().unwrap().1, "{seen:?}");
    }

    #[test]
    fn reports_a_sustained_deviation() {
        let mut guide = Guide::new(journey()).unwrap();
        let mut cues = Cues::new(Mode::Drive);
        guide.fix(51.483, -3.18, 5.).unwrap();
        let mut deviation = None;
        for t in 0..6 {
            let fix = guide.fix(51.485, -3.17, 5.).unwrap();
            assert!(matches!(fix, Fix::Away { direction: "west", .. }));
            if cue_for(&mut cues, &fix, 5., t as f64 * 1000.).deviation {
                deviation = Some(t);
            }
        }
        assert_eq!(deviation, Some(4));
        assert!(matches!(guide.fix(51.485, -3.18, 80.).unwrap(), Fix::Uncertain));
    }

    #[test]
    fn speaks_like_the_planner() {
        let next = NextTurn { metres: 18.4, text: "Turn left.".into(), after: None };
        assert_eq!(spoken_turn("Turn right.", Some(150.), false, None, None), "In 150 metres, Turn right.");
        assert_eq!(spoken_turn("Turn right.", Some(1000.), false, None, None), "In 1 kilometre, Turn right.");
        assert_eq!(spoken_turn("Turn right.", Some(1250.), false, None, None), "In 1.3 kilometres, Turn right.");
        assert_eq!(spoken_turn("Turn right.", Some(3.), false, Some(&next), None), "Turn right. Then in 18 metres, Turn left.");
        assert_eq!(spoken_turn("Turn right, then left.", Some(3.), false, Some(&next), None), "Turn right, then left.");
        assert_eq!(spoken_turn("Arrive.", Some(40.), true, None, None), "Destination in 40 metres.");
        assert_eq!(spoken_turn("Arrive.", None, true, None, None), "Arrive.");
        assert_eq!(spoken_turn("Arrive.", Some(40.), true, None, Some("stop 2")), "Stop 2 in 40 metres.");
        assert_eq!(spoken_turn("Arrive.", Some(4.), true, None, Some("stop 2")), "Near stop 2.");
    }
}
