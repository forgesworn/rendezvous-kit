//! C ABI for the WebAssembly build, compiled only with the `ffi` feature so
//! that crates linking the kit do not export these symbols. Inputs are UTF-8
//! JSON byte slices; each call returns an owned buffer of UTF-8 JSON that the
//! host releases with `traffic_buffer_free`. A failed call returns
//! `{"error":"..."}`.

use crate::json::{self, obj, parse, Value};
use crate::{alerts_json, alerts_on, bulletin_json, coverage, Source};
use forgesworn_map::track::Track;

/// An owned output buffer.
#[repr(C)]
pub struct TrafficBuffer {
    pub ptr: *mut u8,
    pub len: usize,
}

fn reply(result: Result<Value, &'static str>) -> *mut TrafficBuffer {
    let value = result.unwrap_or_else(|e| obj(vec![("error", Some(Value::Str(e.to_string())))]));
    let mut slice = json::write(&value).into_bytes().into_boxed_slice();
    let out = TrafficBuffer { ptr: slice.as_mut_ptr(), len: slice.len() };
    std::mem::forget(slice);
    Box::into_raw(Box::new(out))
}

unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

/// Reserve `len` bytes for an input slice. Returns null when memory runs out.
#[no_mangle]
pub extern "C" fn traffic_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    match std::alloc::Layout::array::<u8>(len) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { std::alloc::alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Release memory from `traffic_alloc`.
///
/// # Safety
/// `ptr` and `len` must come from one `traffic_alloc` call.
#[no_mangle]
pub unsafe extern "C" fn traffic_dealloc(ptr: *mut u8, len: usize) {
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
pub unsafe extern "C" fn traffic_buffer_free(buf: *mut TrafficBuffer) {
    if buf.is_null() {
        return;
    }
    let buf = Box::from_raw(buf);
    if !buf.ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(buf.ptr, buf.len)));
    }
}

fn read_path(value: &Value) -> Result<Vec<[f64; 2]>, &'static str> {
    let fail = "The route must be a list of [lat, lon] pairs";
    value
        .arr()
        .ok_or(fail)?
        .iter()
        .map(|p| match p.arr() {
            Some([Value::Num(lat), Value::Num(lon)]) if lat.abs() <= 90. && lon.abs() <= 180. => Ok([*lat, *lon]),
            _ => Err(fail),
        })
        .collect()
}

/// Read a snapshot from `source` (0 Wales, 1 Scotland) as it stands at
/// `now_ms`: every current report, with its provenance and expiry.
///
/// # Safety
/// The input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn traffic_read(source: u32, snapshot: *const u8, snapshot_len: usize, now_ms: f64) -> *mut TrafficBuffer {
    let Some(source) = Source::from_code(source) else { return reply(Err("Unknown traffic source")) };
    reply(parse(input(snapshot, snapshot_len)).and_then(|data| source.parse(&data, now_ms)).map(|b| bulletin_json(&b)))
}

/// Read a snapshot from `source` (0 Wales, 1 Scotland) as it stands at
/// `now_ms`, and match it against a route given as `[[lat, lon], ...]`.
///
/// # Safety
/// Both inputs must be readable byte ranges.
#[no_mangle]
pub unsafe extern "C" fn traffic_match(
    source: u32,
    snapshot: *const u8,
    snapshot_len: usize,
    route: *const u8,
    route_len: usize,
    now_ms: f64,
) -> *mut TrafficBuffer {
    let Some(source) = Source::from_code(source) else { return reply(Err("Unknown traffic source")) };
    reply((|| {
        let path = read_path(&parse(input(route, route_len))?)?;
        let track = Track::new(&path)?;
        let bulletin = source.parse(&parse(input(snapshot, snapshot_len))?, now_ms)?;
        let alerts = alerts_on(&track, &bulletin);
        Ok(obj(vec![
            ("source", Some(Value::Str(source.name().into()))),
            ("asOf", Some(Value::Num(bulletin.as_of))),
            ("credit", Some(Value::Str(bulletin.credit.clone()))),
            ("expires", Some(Value::Num(bulletin.expires))),
            ("nextChange", bulletin.next_change.map(Value::Num)),
            ("reports", Some(Value::Num(bulletin.reports.len() as f64))),
            ("alerts", Some(alerts_json(&bulletin, &alerts))),
            ("coverage", Some(Value::Num(coverage(source, &path)))),
        ]))
    })())
}

/// Journey times as they stand at `now_ms`, from
/// `{journeys: [{id, minutes, mode}], delays: [...]}`. Only verified,
/// official, current delays to drives apply.
///
/// # Safety
/// The input must be a readable byte range.
#[no_mangle]
pub unsafe extern "C" fn traffic_adjust(journeys: *const u8, journeys_len: usize, now_ms: f64) -> *mut TrafficBuffer {
    reply((|| {
        let (journeys, delays) = crate::delays::read(&parse(input(journeys, journeys_len))?)?;
        let (adjusted, next) = crate::delays::adjust(&journeys, &delays, now_ms)?;
        Ok(crate::delays::adjusted_json(&adjusted, next, now_ms))
    })())
}
