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
