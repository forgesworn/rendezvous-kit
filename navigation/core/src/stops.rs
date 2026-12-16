//! Trips with stops (docs/stops.js and docs/journey.js openItinerary). Each
//! leg is planned on its own, one request per leg carrying only its two
//! points, so nothing on the wire links the legs. The host copies the chosen
//! option of each leg's plan into a trip; the core then times the legs with
//! each stay counted once (combineParts, legTimes), saves the trip in the
//! planner's itinerary format (version 2) and checks a saved one as
//! openItinerary does before any part of it is followed.

use crate::json::{flag, num, obj, Value};
use crate::route::{Mode, Request, Route};
use crate::walks::{read_trip, trip_json, walk_note, walk_time, Stage, Trip as Stages};
use forgesworn_itinerary::schedule;

/// The planner's limit: at most four stops, so five legs.
pub const MOST_LEGS: usize = 5;
/// The longest stay the planner offers, in minutes.
pub const LONGEST_STAY: f64 = 120.;

/// One leg: the chosen option of its plan, with its checked walks and the
/// request that produced it.
pub struct Leg {
    pub request: Request,
    pub route: Route,
    pub walks: [Option<Route>; 2],
}

impl Leg {
    /// journeyChoices: an option the planner would offer for a leg. It drops
    /// options with no length or time, or a pin more than 500 m from the road.
    pub fn usable(route: &Route) -> bool {
        route.km.is_finite() && route.km > 0. && route.seconds.is_finite() && route.seconds > 0. && route.start_gap.max(route.end_gap) <= 500
    }
    fn walk_refs(&self) -> [Option<&Route>; 2] {
        [self.walks[0].as_ref(), self.walks[1].as_ref()]
    }
    /// walkingMinutes: each checked walk rounded up on its own.
    fn walk_minutes(&self) -> f64 {
        self.walks.iter().flatten().map(|w| walk_time(w.seconds / 60.)).sum()
    }
    /// stops.js minutes(): the road's time rounded up, plus the walks.
    fn minutes(&self) -> f64 {
        (self.route.seconds / 60.).ceil() + self.walk_minutes()
    }
    /// stops.js length(): the road's length plus walkingKm, in the planner's order.
    fn km(&self) -> f64 {
        let walk = |i: usize| self.walks[i].as_ref().map_or(0., |w| w.km);
        self.route.km + (walk(0) + walk(1))
    }
    /// remainingGaps: a checked walk closes its gap.
    fn gaps(&self) -> [u32; 2] {
        [
            if self.walks[0].is_some() { 0 } else { self.route.start_gap },
            if self.walks[1].is_some() { 0 } else { self.route.end_gap },
        ]
    }
    /// walkingNotes, in travel order.
    fn walk_notes(&self) -> String {
        [(0, Stage::FirstWalk), (1, Stage::Walk)]
            .iter()
            .filter_map(|(i, stage)| self.walks[*i].as_ref().map(|w| walk_note(w.km, w.seconds / 60., *stage)))
            .collect::<Vec<_>>()
            .join(" · ")
    }
    /// The saved journey for this leg, to `name` (as nav_plan_journey).
    pub fn journey(&self, name: &str) -> Value {
        trip_json(&self.route, name, self.request.mode, &self.request.avoid, self.walk_refs())
    }
}

/// What the summary shows of one leg, live or saved.
pub struct Facts {
    /// Whole minutes, the walks included.
    pub minutes: f64,
    pub km: f64,
    pub warnings: Vec<&'static str>,
    /// The gaps still unchecked (remainingGaps).
    pub gaps: [u32; 2],
    /// walkingNotes.
    pub walks: String,
}

impl Leg {
    fn facts(&self) -> Facts {
        Facts { minutes: self.minutes(), km: self.km(), warnings: self.route.warnings.clone(), gaps: self.gaps(), walks: self.walk_notes() }
    }
}

/// docs/arrival.js timing(): a saved part's whole minutes, as the planner's
/// arrival board reckons a saved trip. A saved journey keeps only its step
/// times, so the road is the sum of every step's minutes but the last,
/// rounded up past floating-point noise; each walk is rounded up on its own.
pub struct Timing {
    pub first: f64,
    pub road: f64,
    pub last: f64,
    pub ferry: bool,
}

impl Timing {
    pub fn of(part: &Stages) -> Timing {
        let steps = &part.road.journey.steps;
        let road = steps[..steps.len() - 1].iter().fold(0., |sum, s| sum + s.minutes);
        Timing {
            first: part.first_walk.as_ref().map_or(0., |w| walk_time(w.minutes)),
            road: (road - 1e-9).ceil(),
            last: part.walk.as_ref().map_or(0., |w| walk_time(w.minutes)),
            ferry: steps.iter().any(|s| s.ferry),
        }
    }
    pub fn total(&self) -> f64 {
        self.first + self.road + self.last
    }
}

/// A saved part as the summary shows it: the planner's whole minutes
/// (Timing), and the core's saved-journey length (the road's shape, as
/// nav_guide_info's `metres`, plus each walk's saved distanceKm). Only a
/// ferry survives in a saved journey, so it is the only warning.
pub fn saved_facts(part: &Stages) -> Facts {
    let timing = Timing::of(part);
    let road = &part.road.journey;
    let walk = |w: &Option<crate::walks::Walk>| w.as_ref().map_or(0., |w| w.km);
    let notes: Vec<String> = [(&part.first_walk, Stage::FirstWalk), (&part.walk, Stage::Walk)]
        .iter()
        .filter_map(|(w, stage)| w.as_ref().map(|w| walk_note(w.km, w.minutes, *stage)))
        .collect();
    Facts {
        minutes: timing.total(),
        km: part.road.length_metres() / 1000. + (walk(&part.first_walk) + walk(&part.walk)),
        warnings: if timing.ferry { vec!["Ferry"] } else { Vec::new() },
        gaps: [
            if part.first_walk.is_some() { 0 } else { road.start_gap.unwrap_or(0) },
            if part.walk.is_some() { 0 } else { road.end_gap.unwrap_or(0) },
        ],
        walks: notes.join(" · "),
    }
}

/// combineParts and legTimes with no clock: the trip starts at minute 0.
pub fn summary(legs: &[Facts], stays: &[u32]) -> Result<Value, &'static str> {
    let invalid = "Invalid itinerary";
    let travel = legs
        .iter()
        .map(|leg| if (0. ..=u32::MAX as f64).contains(&leg.minutes) { Ok(leg.minutes as u32) } else { Err(invalid) })
        .collect::<Result<Vec<u32>, _>>()?;
    let timed = schedule(&travel, stays, None).ok_or(invalid)?;
    let mut warnings: Vec<&str> = Vec::new();
    for leg in legs {
        for w in &leg.warnings {
            if !warnings.contains(w) {
                warnings.push(w);
            }
        }
    }
    let strings = |list: &[&str]| Value::Arr(list.iter().map(|w| Value::Str(w.to_string())).collect());
    let rows = legs
        .iter()
        .enumerate()
        .map(|(i, leg)| {
            let (depart, arrive) = timed.legs[i];
            let access = access_note(leg.gaps);
            obj(vec![
                ("depart", num(depart as f64)),
                ("arrive", num(arrive as f64)),
                ("minutes", num((arrive - depart) as f64)),
                ("km", num(leg.km)),
                ("stay", stays.get(i).map(|s| Value::Num(*s as f64))),
                ("warnings", Some(strings(&leg.warnings))),
                // Marked areas are refused by this core (guide.rs), so no leg has one.
                ("detour", flag(false)),
                ("walks", (!leg.walks.is_empty()).then(|| Value::Str(leg.walks.clone()))),
                ("access", (!access.is_empty()).then_some(Value::Str(access))),
            ])
        })
        .collect();
    Ok(obj(vec![
        ("durationMinutes", num(timed.duration as f64)),
        ("distanceKm", num(legs.iter().fold(0., |sum, leg| sum + leg.km))),
        ("waiting", num(stays.iter().map(|s| f64::from(*s)).sum())),
        ("ferry", flag(legs.iter().any(|leg| leg.warnings.contains(&"Ferry")))),
        ("hasGap", flag(legs.iter().any(|leg| leg.gaps.iter().any(|g| *g > 0)))),
        ("warnings", Some(strings(&warnings))),
        ("legs", Some(Value::Arr(rows))),
    ]))
}

/// guidance.js accessNote for the gaps still unchecked.
pub fn access_note(gaps: [u32; 2]) -> String {
    let parts: Vec<String> = [(gaps[0], "at start"), (gaps[1], "at finish")]
        .iter()
        .filter(|(g, _)| *g > 0)
        .map(|(g, at)| format!("{g} m {at}"))
        .collect();
    if parts.is_empty() {
        String::new()
    } else {
        format!("Unrouted · {}. Allow extra time.", parts.join(" · "))
    }
}

/// A trip being put together from separately planned legs.
#[derive(Default)]
pub struct Trip {
    pub legs: Vec<Leg>,
}

impl Trip {
    /// Put `leg` in place `at`: the next place appends, an earlier one
    /// replaces. Every leg keeps one mode. On an error the trip is unchanged.
    pub fn set(&mut self, at: usize, leg: Leg) -> Result<(), &'static str> {
        if at > self.legs.len() {
            return Err("No such leg");
        }
        if at == self.legs.len() && at == MOST_LEGS {
            return Err("Too many legs");
        }
        if !Leg::usable(&leg.route) {
            return Err("No usable route");
        }
        if self.legs.iter().enumerate().any(|(i, other)| i != at && other.request.mode != leg.request.mode) {
            return Err("Invalid trip mode");
        }
        if at == self.legs.len() {
            self.legs.push(leg);
        } else {
            self.legs[at] = leg;
        }
        Ok(())
    }

    /// combineParts and legTimes with no clock: the trip starts at minute 0.
    pub fn summary(&self, stays: &[u32]) -> Result<Value, &'static str> {
        summary(&self.legs.iter().map(Leg::facts).collect::<Vec<_>>(), stays)
    }

    /// The planner's itinerary (docs/direct.js openPart): `{version: 2,
    /// index, stays, parts}`, each part the leg's saved journey to its
    /// destination's name. Checked as openItinerary checks it.
    pub fn record(&self, names: &Value, stays: Value, index: u32) -> Result<Value, &'static str> {
        let names = names.arr().filter(|n| n.len() == self.legs.len()).ok_or("Invalid names")?;
        let parts = self
            .legs
            .iter()
            .zip(names)
            .map(|(leg, name)| name.str().map(|name| leg.journey(name)).ok_or("Invalid names"))
            .collect::<Result<Vec<Value>, _>>()?;
        let record = obj(vec![
            ("version", num(2.)),
            ("index", num(f64::from(index))),
            ("stays", Some(stays)),
            ("parts", Some(Value::Arr(parts))),
        ]);
        read_record(&record)?;
        Ok(record)
    }
}

/// Read a stays list for `legs` legs: whole minutes from 0 to 120, one
/// between each pair of legs.
pub fn read_stays(value: &Value, legs: usize) -> Result<Vec<u32>, &'static str> {
    let list = value.arr().filter(|l| legs >= 2 && l.len() + 1 == legs).ok_or("Invalid stays")?;
    list.iter()
        .map(|v| v.num().filter(|n| n.fract() == 0. && (0. ..=LONGEST_STAY).contains(n)).map(|n| n as u32).ok_or("Invalid stays"))
        .collect()
}

/// A saved itinerary, every part checked as openItinerary checks it.
pub struct Itinerary {
    pub parts: Vec<Stages>,
    pub stays: Vec<u32>,
    pub names: Vec<String>,
}

impl Itinerary {
    /// The saved trip's totals and leg times, in nav_trip_summary's shape.
    pub fn summary(&self) -> Result<Value, &'static str> {
        summary(&self.parts.iter().map(saved_facts).collect::<Vec<_>>(), &self.stays)
    }
}

/// openItinerary: the record's shape first ("Invalid trip"), then each part
/// in order as openJourney prepares it, with one mode for every part
/// ("Invalid trip mode"). The first error is the planner's.
pub fn read_record(value: &Value) -> Result<Itinerary, &'static str> {
    let invalid = "Invalid trip";
    if value.get("version").and_then(Value::num) != Some(2.) {
        return Err(invalid);
    }
    let parts = value.get("parts").and_then(Value::arr).filter(|p| (2..=MOST_LEGS).contains(&p.len())).ok_or(invalid)?;
    let stays = value.get("stays").map_or(Err(invalid), |s| read_stays(s, parts.len()).map_err(|_| invalid))?;
    let index = value.get("index").and_then(Value::num).ok_or(invalid)?;
    if index.fract() != 0. || index < 0. || index >= parts.len() as f64 {
        return Err(invalid);
    }
    let mut read: Vec<Stages> = Vec::with_capacity(parts.len());
    let mut mode: Option<Mode> = None;
    for part in parts {
        let trip = read_trip(part)?;
        let this = trip.road.journey.mode;
        if *mode.get_or_insert(this) != this {
            return Err("Invalid trip mode");
        }
        read.push(trip);
    }
    let names = read.iter().map(|t| t.road.journey.name.clone()).collect();
    Ok(Itinerary { parts: read, stays, names })
}

/// Where a part sits in its itinerary, for a session following one stage of it.
pub struct Place {
    pub part: usize,
    pub parts: usize,
    /// The stay after this part, in minutes; 0 for none or the last part.
    pub stay: u32,
    /// The next part's destination and first stage, when there is one.
    pub next: Option<(String, Stage)>,
    /// The road's planned gap at its end, kept across new routes.
    pub end_gap: Option<u32>,
    /// From the end of each stage of this part to the end of the trip, in
    /// whole minutes (arrival.js arrivalPlan with nothing left of the
    /// current stage). None while a ferry lies ahead, as the arrival board
    /// has it: in any later part, or, during the first walk or the road, in
    /// this part's road.
    pub after: [Option<f64>; 3],
}

impl Place {
    pub fn new(itinerary: &Itinerary, part: usize) -> Place {
        let next = itinerary.parts.get(part + 1).map(|t| (itinerary.names[part + 1].clone(), t.stages()[0]));
        let timings: Vec<Timing> = itinerary.parts.iter().map(Timing::of).collect();
        let fits = |n: f64| (0. ..=u32::MAX as f64).contains(&n);
        let fit = timings.iter().all(|t| fits(t.total()));
        let later = itinerary.stays[part..].iter().map(|s| f64::from(*s)).sum::<f64>()
            + timings[part + 1..].iter().map(Timing::total).sum::<f64>();
        let this = &timings[part];
        let clear = fit && !timings[part + 1..].iter().any(|t| t.ferry);
        let after = [
            (clear && !this.ferry).then_some(this.road + this.last + later),
            (clear && !this.ferry).then_some(this.last + later),
            clear.then_some(later),
        ];
        Place {
            part,
            parts: itinerary.parts.len(),
            stay: itinerary.stays.get(part).copied().unwrap_or(0),
            next,
            end_gap: itinerary.parts[part].road.journey.end_gap,
            after,
        }
    }

    /// At the end of the part's last stage, with another part to follow, the
    /// stage ends at stop `part + 1`, and its arrival names that stop.
    pub fn mark(&self, trip: &mut Stages, stage: Stage) {
        if self.next.is_some() && trip.stages().last() == Some(&stage) {
            if let Some(guide) = trip.guide_mut(stage) {
                guide.end_at_stop(self.part + 1);
            }
        }
    }

    /// The info fields for a session at `stage` of this part. At the end of
    /// the part's last stage, with another part to follow, `next` and
    /// `endNote` say what comes next in the planner's words (docs/journey.js
    /// atStop): "Next · <destination>", and "Stop i of n. Planned stay N
    /// minutes." after any note that the road ends short of the stop.
    pub fn fields(&self, trip: &Stages, stage: Stage, rerouted: bool, fields: &mut Vec<(&'static str, Option<Value>)>) {
        fields.push(("part", num(self.part as f64)));
        fields.push(("parts", num(self.parts as f64)));
        let at = match stage {
            Stage::FirstWalk => 0,
            Stage::Road => 1,
            Stage::Walk => 2,
        };
        fields.push(("afterMinutes", self.after[at].map(Value::Num)));
        let Some((name, first)) = &self.next else { return };
        if trip.stages().last() != Some(&stage) {
            return;
        }
        let stop = format!("Stop {} of {}", self.part + 1, self.parts - 1);
        let stay = if self.stay > 0 { format!(" Planned stay {} minutes.", self.stay) } else { String::new() };
        let mut note = format!("{stop}.{stay}");
        // openJourney's endNote, shown before the stop when the road ends short of it.
        let current_gap = trip.road.journey.end_gap;
        if stage == Stage::Road && (self.end_gap.is_some() || current_gap.is_some()) {
            let road = if rerouted {
                "Road route ends near the original stop. Check access to the pin.".to_string()
            } else {
                format!(
                    "Road route ends here. The pin is about {} metres away in a straight line. Check access.",
                    self.end_gap.unwrap_or(0)
                )
            };
            note = format!("{road} {note}");
        }
        for (key, value) in fields.iter_mut() {
            match *key {
                "next" => *value = Some(Value::Str(format!("Next · {name}"))),
                "endNote" => *value = Some(Value::Str(note.clone())),
                _ => {}
            }
        }
        fields.push(("stop", Some(Value::Str(stop))));
        fields.push(("stay", (self.stay > 0).then_some(Value::Num(f64::from(self.stay)))));
        fields.push(("nextPart", num((self.part + 1) as f64)));
        fields.push(("nextStage", Some(Value::Str(first.key().into()))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn access_note_matches_the_planner() {
        assert_eq!(access_note([0, 0]), "");
        assert_eq!(access_note([40, 0]), "Unrouted · 40 m at start. Allow extra time.");
        assert_eq!(access_note([40, 120]), "Unrouted · 40 m at start · 120 m at finish. Allow extra time.");
    }

    #[test]
    fn stays_are_whole_minutes_up_to_two_hours() {
        let read = |text: &str, legs| read_stays(&crate::json::parse(text.as_bytes()).unwrap(), legs);
        assert_eq!(read("[0,120]", 3), Ok(vec![0, 120]));
        for (text, legs) in [("[121]", 2), ("[-1]", 2), ("[1.5]", 2), ("[\"5\"]", 2), ("[]", 1), ("[1]", 3), ("{}", 2)] {
            assert_eq!(read(text, legs), Err("Invalid stays"), "{text}");
        }
    }
}
