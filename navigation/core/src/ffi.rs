//! C ABI shared by every host. Inputs are UTF-8 JSON byte slices; outputs are
//! owned buffers of UTF-8 JSON that the host must release with
//! `nav_buffer_free`. A failed call returns `{"error":"..."}` or, for
//! constructors, a null handle with the reason in `nav_error`.

use crate::guide::{cue_for, fix_json, Cues, Guide, Journey};
use crate::json::{self, obj, parse, Value};
use crate::places::{coordinates, from_pack, postcode_area, Towns};
use crate::route::{decode_routes, journey_json, summary, Request, Route};
use crate::search::Directory;
use crate::traffic::{alerts_json, alerts_on};
use forgesworn_map::track::Track;
use std::cell::RefCell;

/// An owned output buffer.
#[repr(C)]
pub struct NavBuffer {
    pub ptr: *mut u8,
    pub len: usize,
}

thread_local! {
    static ERROR: RefCell<String> = const { RefCell::new(String::new()) };
}

fn buffer(bytes: Vec<u8>) -> *mut NavBuffer {
    let mut slice = bytes.into_boxed_slice();
    let out = NavBuffer { ptr: slice.as_mut_ptr(), len: slice.len() };
    std::mem::forget(slice);
    Box::into_raw(Box::new(out))
}

fn reply(result: Result<Value, &'static str>) -> *mut NavBuffer {
    let value = result.unwrap_or_else(|e| obj(vec![("error", Some(Value::Str(e.to_string())))]));
    buffer(json::write(&value).into_bytes())
}

fn fail<T>(error: &'static str) -> *mut T {
    ERROR.with(|e| *e.borrow_mut() = error.to_string());
    std::ptr::null_mut()
}

unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

unsafe fn text<'a>(ptr: *const u8, len: usize) -> Result<&'a str, &'static str> {
    std::str::from_utf8(input(ptr, len)).map_err(|_| "Invalid UTF-8")
}

/// Reserve `len` bytes for an input slice. Returns null when memory runs out.
#[no_mangle]
pub extern "C" fn nav_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    match std::alloc::Layout::array::<u8>(len) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { std::alloc::alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Release memory from `nav_alloc`.
///
/// # Safety
/// `ptr` and `len` must come from one `nav_alloc` call.
#[no_mangle]
pub unsafe extern "C" fn nav_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = std::alloc::Layout::array::<u8>(len) {
        std::alloc::dealloc(ptr, layout);
    }
}

/// Release an output buffer.
///
/// # Safety
/// `buf` must come from this library and be released once.
#[no_mangle]
pub unsafe extern "C" fn nav_buffer_free(buf: *mut NavBuffer) {
    if buf.is_null() {
        return;
    }
    let buf = Box::from_raw(buf);
    if !buf.ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(buf.ptr, buf.len)));
    }
}

/// The reason the last constructor returned null.
#[no_mangle]
pub extern "C" fn nav_error() -> *mut NavBuffer {
    let message = ERROR.with(|e| e.borrow().clone());
    buffer(json::write(&obj(vec![("error", Some(Value::Str(message)))])).into_bytes())
}

/// Build the router body for `{from, to, mode, avoid?, alternates?}`.
///
/// # Safety
/// The input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn nav_route_request(ptr: *const u8, len: usize) -> *mut NavBuffer {
    reply(parse(input(ptr, len)).and_then(|v| Request::read(&v)).map(|r| r.body()))
}

/// Decoded road options from one router response.
pub struct Plan {
    request: Request,
    routes: Vec<Route>,
    tracks: Vec<Track>,
}

/// Decode a router response for the request that produced it. Options that
/// cannot be followed are dropped, so every offered route can be guided.
///
/// # Safety
/// Both inputs must be readable byte ranges.
#[no_mangle]
pub unsafe extern "C" fn nav_plan_new(
    request_ptr: *const u8,
    request_len: usize,
    response_ptr: *const u8,
    response_len: usize,
) -> *mut Plan {
    let result = (|| {
        let request = Request::read(&parse(input(request_ptr, request_len))?)?;
        let routes = decode_routes(&parse(input(response_ptr, response_len))?, &request)?;
        let far = !routes.is_empty() && routes.iter().all(|r| r.start_gap > 500 || r.end_gap > 500);
        let usable: Vec<(Route, Track)> = routes
            .into_iter()
            .filter_map(|route| {
                let journey = Journey::read(&journey_json(&route, "Route", request.mode, &request.avoid)).ok()?;
                let track = Track::new(&journey.path).ok()?;
                Some((route, track))
            })
            .collect();
        if usable.is_empty() {
            return Err(if far {
                "The start or destination is more than 500 m from a road. Choose a point nearer a road."
            } else {
                "No usable route"
            });
        }
        let (routes, tracks) = usable.into_iter().unzip();
        Ok(Plan { request, routes, tracks })
    })();
    match result {
        Ok(plan) => Box::into_raw(Box::new(plan)),
        Err(e) => fail(e),
    }
}

/// Compare every option.
///
/// # Safety
/// `plan` must be a live handle from `nav_plan_new`.
#[no_mangle]
pub unsafe extern "C" fn nav_plan_summary(plan: *const Plan) -> *mut NavBuffer {
    let Some(plan) = plan.as_ref() else { return reply(Err("No plan")) };
    reply(Ok(summary(&plan.routes)))
}

/// Match a traffic snapshot (source 0 Wales, 1 Scotland) against every option at `now_ms`.
///
/// # Safety
/// `plan` must be live and the input readable.
#[no_mangle]
pub unsafe extern "C" fn nav_plan_traffic(plan: *const Plan, ptr: *const u8, len: usize, now_ms: f64, source: u32) -> *mut NavBuffer {
    let Some(plan) = plan.as_ref() else { return reply(Err("No plan")) };
    let Some(source) = crate::traffic::Source::from_code(source) else { return reply(Err("Unknown traffic source")) };
    reply(parse(input(ptr, len)).and_then(|data| {
        let bulletin = source.parse(&data, now_ms)?;
        let routes = plan.tracks.iter().map(|t| alerts_json(&bulletin, &alerts_on(t, &bulletin))).collect();
        // The share of each route this source reports on, rounded to 0.001,
        // so the host never says "no reports nearby" of a route it misses.
        let coverage = plan
            .routes
            .iter()
            .map(|r| Value::Num((crate::traffic::coverage(source, &r.path) * 1000.0).round() / 1000.0))
            .collect();
        Ok(obj(vec![
            ("source", Some(Value::Str(source.name().into()))),
            ("asOf", Some(Value::Num(bulletin.as_of))),
            ("credit", Some(Value::Str(bulletin.credit.clone()))),
            ("expires", Some(Value::Num(bulletin.expires))),
            ("nextChange", bulletin.next_change.map(Value::Num)),
            ("routes", Some(Value::Arr(routes))),
            ("coverage", Some(Value::Arr(coverage))),
        ]))
    }))
}

/// The saved journey for one option, named by the host.
///
/// # Safety
/// `plan` must be live and the name readable.
#[no_mangle]
pub unsafe extern "C" fn nav_plan_journey(plan: *const Plan, index: u32, ptr: *const u8, len: usize) -> *mut NavBuffer {
    let Some(plan) = plan.as_ref() else { return reply(Err("No plan")) };
    reply(text(ptr, len).and_then(|name| {
        let route = plan.routes.get(index as usize).ok_or("No such route")?;
        let journey = journey_json(route, name, plan.request.mode, &plan.request.avoid);
        Journey::read(&journey)?;
        Ok(journey)
    }))
}

/// Release a plan.
///
/// # Safety
/// `plan` must come from `nav_plan_new` and be released once.
#[no_mangle]
pub unsafe extern "C" fn nav_plan_free(plan: *mut Plan) {
    if !plan.is_null() {
        drop(Box::from_raw(plan));
    }
}

/// One journey being followed, with its prompt state.
pub struct Session {
    guide: Guide,
    cues: Cues,
}

/// Validate a saved journey and prepare to follow it.
///
/// # Safety
/// The input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn nav_guide_new(ptr: *const u8, len: usize) -> *mut Session {
    let result = parse(input(ptr, len)).and_then(|v| Journey::read(&v)).and_then(Guide::new);
    match result {
        Ok(guide) => {
            let cues = Cues::new(guide.journey.mode);
            Box::into_raw(Box::new(Session { guide, cues }))
        }
        Err(e) => fail(e),
    }
}

/// The journey's shape and directions for display.
///
/// # Safety
/// `session` must be live.
#[no_mangle]
pub unsafe extern "C" fn nav_guide_info(session: *const Session) -> *mut NavBuffer {
    let Some(s) = session.as_ref() else { return reply(Err("No journey")) };
    let g = &s.guide;
    let steps = g
        .journey
        .steps
        .iter()
        .enumerate()
        .map(|(i, step)| {
            obj(vec![
                ("text", Some(Value::Str(step.text.clone()))),
                ("street", step.street.clone().map(Value::Str)),
                ("type", step.kind.map(|k| Value::Num(k as f64))),
                ("roundaboutExit", step.roundabout_exit.map(|k| Value::Num(k as f64))),
                ("ferry", step.ferry.then_some(Value::Bool(true))),
                ("metres", Some(Value::Num(g.start_metres(i)))),
                ("minutes", Some(Value::Num(step.minutes))),
            ])
        })
        .collect();
    let path = g.journey.path.iter().map(|[a, b]| Value::Arr(vec![Value::Num(*a), Value::Num(*b)])).collect();
    reply(Ok(obj(vec![
        ("name", Some(Value::Str(g.journey.name.clone()))),
        ("mode", Some(Value::Str(g.journey.mode.name().into()))),
        ("metres", Some(Value::Num(g.length_metres()))),
        ("minutes", Some(Value::Num(g.total_minutes()))),
        ("startGap", g.journey.start_gap.map(|n| Value::Num(n as f64))),
        ("endGap", g.journey.end_gap.map(|n| Value::Num(n as f64))),
        ("lanes", (!g.journey.lanes.is_empty()).then_some(Value::Num(g.journey.lanes.len() as f64))),
        ("steps", Some(Value::Arr(steps))),
        ("path", Some(Value::Arr(path))),
    ])))
}

/// Consume one position. `time_ms` is the fix's own timestamp.
///
/// # Safety
/// `session` must be live.
#[no_mangle]
pub unsafe extern "C" fn nav_guide_fix(session: *mut Session, lat: f64, lon: f64, accuracy: f64, time_ms: f64) -> *mut NavBuffer {
    let Some(s) = session.as_mut() else { return reply(Err("No journey")) };
    if !time_ms.is_finite() {
        return reply(Err("Invalid sample time"));
    }
    reply(s.guide.fix(lat, lon, accuracy).map(|fix| {
        let cue = cue_for(&mut s.cues, &fix, accuracy, time_ms);
        fix_json(&s.guide, &fix, cue)
    }))
}

/// Forget progress, for example after a pause.
///
/// # Safety
/// `session` must be live.
#[no_mangle]
pub unsafe extern "C" fn nav_guide_reset(session: *mut Session) {
    if let Some(s) = session.as_mut() {
        s.guide.reset();
        s.cues.reset();
    }
}

/// Release a journey and everything it learned about the trip.
///
/// # Safety
/// `session` must come from `nav_guide_new` and be released once.
#[no_mangle]
pub unsafe extern "C" fn nav_guide_free(session: *mut Session) {
    if !session.is_null() {
        drop(Box::from_raw(session));
    }
}

/// Index the town directory, given its JSON rows.
///
/// # Safety
/// The input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn nav_towns_new(ptr: *const u8, len: usize) -> *mut Towns {
    match parse(input(ptr, len)).and_then(|v| Towns::read(&v)) {
        Ok(towns) => Box::into_raw(Box::new(towns)),
        Err(e) => fail(e),
    }
}

/// Search towns, or read typed coordinates.
///
/// # Safety
/// `towns` must be live and the query readable.
#[no_mangle]
pub unsafe extern "C" fn nav_towns_search(towns: *const Towns, ptr: *const u8, len: usize) -> *mut NavBuffer {
    let Some(towns) = towns.as_ref() else { return reply(Err("No directory")) };
    reply(text(ptr, len).map(|q| match coordinates(q) {
        Some(place) => Value::Arr(vec![place.json()]),
        None => Value::Arr(towns.search(q).iter().map(|p| p.json()).collect()),
    }))
}

/// Release the town index.
///
/// # Safety
/// `towns` must come from `nav_towns_new` and be released once.
#[no_mangle]
pub unsafe extern "C" fn nav_towns_free(towns: *mut Towns) {
    if !towns.is_null() {
        drop(Box::from_raw(towns));
    }
}

/// Index the town list (JSON rows), a landmark list (JSON rows) and a
/// street index (uncompressed RVS1); the last two may be empty. `complete`
/// is false for the bundled landmark and town-centre street subsets, and
/// true for the planner's full venue and street lists, which join results
/// as the planner does once both are loaded.
///
/// # Safety
/// Each input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn nav_directory_new(
    towns_ptr: *const u8,
    towns_len: usize,
    landmarks_ptr: *const u8,
    landmarks_len: usize,
    streets_ptr: *const u8,
    streets_len: usize,
    complete: bool,
) -> *mut Directory {
    let made = parse(input(towns_ptr, towns_len)).and_then(|v| Towns::read(&v)).and_then(|towns| {
        Directory::new(towns, input(landmarks_ptr, landmarks_len), input(streets_ptr, streets_len).to_vec(), complete)
    });
    match made {
        Ok(directory) => Box::into_raw(Box::new(directory)),
        Err(e) => fail(e),
    }
}

/// Search towns, landmarks and town-centre streets on the device, given
/// `{"text":"...","near":{"lat":..,"lon":..}}`. `near` is optional: a point
/// the traveller already chose, never a position read for the search.
///
/// # Safety
/// `directory` must be live and the query readable.
#[no_mangle]
pub unsafe extern "C" fn nav_directory_search(directory: *const Directory, ptr: *const u8, len: usize) -> *mut NavBuffer {
    let Some(directory) = directory.as_ref() else { return reply(Err("No directory")) };
    reply(parse(input(ptr, len)).and_then(|q| {
        let text = json::field(&q, "text").and_then(Value::str).ok_or("Expected text")?;
        let near = match json::field(&q, "near") {
            None => None,
            Some(p) => {
                let lat = json::field(p, "lat").and_then(Value::num).filter(|v| (-90.0..=90.0).contains(v));
                let lon = json::field(p, "lon").and_then(Value::num).filter(|v| (-180.0..=180.0).contains(v));
                Some((lat.ok_or("Invalid location")?, lon.ok_or("Invalid location")?))
            }
        };
        Ok(Value::Arr(directory.search(text, near).iter().map(|h| h.json()).collect()))
    }))
}

/// Release the search directory.
///
/// # Safety
/// `directory` must come from `nav_directory_new` and be released once.
#[no_mangle]
pub unsafe extern "C" fn nav_directory_free(directory: *mut Directory) {
    if !directory.is_null() {
        drop(Box::from_raw(directory));
    }
}

/// The postcode area letters to fetch, or null for other text.
///
/// # Safety
/// The query must be readable.
#[no_mangle]
pub unsafe extern "C" fn nav_postcode_area(ptr: *const u8, len: usize) -> *mut NavBuffer {
    reply(text(ptr, len).map(|q| postcode_area(q).map_or(Value::Null, Value::Str)))
}

/// Match a full postcode inside a downloaded area pack.
///
/// # Safety
/// Both inputs must be readable.
#[no_mangle]
pub unsafe extern "C" fn nav_postcode_match(pack_ptr: *const u8, pack_len: usize, ptr: *const u8, len: usize) -> *mut NavBuffer {
    reply(text(ptr, len).and_then(|q| {
        let pack = parse(input(pack_ptr, pack_len))?;
        Ok(Value::Arr(from_pack(&pack, q).iter().map(|p| p.json()).collect()))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe fn read(buf: *mut NavBuffer) -> String {
        let b = &*buf;
        let s = String::from_utf8(std::slice::from_raw_parts(b.ptr, b.len).to_vec()).unwrap();
        nav_buffer_free(buf);
        s
    }

    #[test]
    fn errors_come_back_as_json() {
        unsafe {
            let bad = b"{";
            assert_eq!(read(nav_route_request(bad.as_ptr(), bad.len())), r#"{"error":"Expected a key"}"#);
            assert!(nav_guide_new(bad.as_ptr(), bad.len()).is_null());
            assert_eq!(read(nav_error()), r#"{"error":"Expected a key"}"#);
            let area = b"cf10 3np";
            assert_eq!(read(nav_postcode_area(area.as_ptr(), area.len())), r#""CF""#);
        }
    }
}
