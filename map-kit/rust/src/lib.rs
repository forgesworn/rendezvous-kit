//! Packed XYZ tile addresses. The 48-bit value is lossless in JavaScript.
const SCALE: i64 = 1 << 24;

/// XYZ tile at zoom 0 through 24, or -1 for invalid input.
#[no_mangle]
pub extern "C" fn map_tile(lat: f64, lon: f64, zoom: i32) -> i64 {
    if !(-90.0..=90.0).contains(&lat)
        || !(-180.0..=180.0).contains(&lon)
        || !(0..=24).contains(&zoom)
    {
        return -1;
    }
    let n = 1_i64 << zoom;
    let index = |x: f64| ((x * n as f64).floor() as i64).clamp(0, n - 1);
    let x = index((lon + 180.) / 360.);
    let y = index((1. - lat.to_radians().tan().asinh() / std::f64::consts::PI) * 0.5);
    x * SCALE + y
}

/// Kotlin/JVM static native method, including Android arm64.
#[no_mangle]
pub extern "system" fn Java_dev_forgesworn_map_MapKit_packed(
    _: *mut std::ffi::c_void,
    _: *mut std::ffi::c_void,
    lat: f64,
    lon: f64,
    zoom: i32,
) -> i64 {
    map_tile(lat, lon, zoom)
}

#[test]
fn boundaries() {
    assert_eq!(map_tile(0., 0., 2), 2 * SCALE + 2);
    assert_eq!(map_tile(90., 180., 14), 16383 * SCALE);
    assert_eq!(map_tile(-90., -180., 14), 16383);
    assert_eq!(map_tile(f64::NAN, 0., 1), -1);
    assert_eq!(map_tile(0., 0., 25), -1);
}

#[test]
fn segment_projection() {
    assert_eq!(map_project(0., 2., 0., 0., 0., 1.), 1.);
    assert_eq!(map_project(0., 0., 1., 1., 1., 1.), 0.);
    assert!((map_project(0., 180., 0., 179.99, 0., -179.99) - 0.5).abs() < 1e-9);
    assert!(map_project(f64::NAN, 0., 1., 1., 2., 2.).is_nan());
}

/// Closest fraction on a short segment, or NaN for invalid coordinates.
#[no_mangle]
pub extern "C" fn map_project(
    lat: f64,
    lon: f64,
    a_lat: f64,
    a_lon: f64,
    b_lat: f64,
    b_lon: f64,
) -> f64 {
    let valid = |y: f64, x: f64| (-90.0..=90.0).contains(&y) && (-180.0..=180.0).contains(&x);
    if !(valid(lat, lon) && valid(a_lat, a_lon) && valid(b_lat, b_lon)) {
        return f64::NAN;
    }
    let scale = ((a_lat + b_lat) * 0.5).to_radians().cos();
    let dx = wrap(b_lon - a_lon) * scale;
    let dy = b_lat - a_lat;
    fraction(wrap(lon - a_lon) * scale, lat - a_lat, dx, dy)
}

fn wrap(x: f64) -> f64 {
    if x > 180. {
        x - 360.
    } else if x < -180. {
        x + 360.
    } else {
        x
    }
}

fn fraction(x: f64, y: f64, dx: f64, dy: f64) -> f64 {
    let length = dx * dx + dy * dy;
    if length == 0. {
        return 0.;
    }
    ((x * dx + y * dy) / length).clamp(0., 1.)
}

/// Kotlin/JVM projection primitive for a segment of a road shape.
#[no_mangle]
pub extern "system" fn Java_dev_forgesworn_map_MapKit_projection(
    _: *mut std::ffi::c_void,
    _: *mut std::ffi::c_void,
    lat: f64,
    lon: f64,
    a_lat: f64,
    a_lon: f64,
    b_lat: f64,
    b_lon: f64,
) -> f64 {
    map_project(lat, lon, a_lat, a_lon, b_lat, b_lon)
}

/// Borrowed street and house number indexes.
pub mod streets;

/// Screen-space label placement and overlap tests.
pub mod labels;

mod corridor;
pub use corridor::route_tiles;

pub mod track;
