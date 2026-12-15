//! Traffic Kit: reads official traffic snapshots strictly, judges their
//! freshness at a time the caller supplies, decides which areas a source
//! covers and matches reports to a route. It performs no I/O and reads no
//! clock. A matched report is advisory: nothing here closes a road. Journey
//! times change only through `delays::adjust`, and only for verified,
//! official, current delays to drives that the caller supplies.
//!
//! Coordinates are WGS84 `[lat, lon]` in degrees, distances are metres and
//! times are milliseconds since the Unix epoch.

#[cfg(feature = "ffi")]
pub mod ffi;
pub mod delays;
pub mod json;
mod traffic;

pub use traffic::*;

#[cfg(test)]
mod vectors;

/// Haversine distance in metres, matching geohash-kit's geodesy module.
pub(crate) fn distance(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    const EARTH_RADIUS_M: f64 = 6_371_000.;
    const RAD: f64 = std::f64::consts::PI / 180.;
    let d_lat = (lat2 - lat1) * RAD;
    let d_lon = (lon2 - lon1) * RAD;
    let a = (d_lat / 2.).sin().powi(2) + (lat1 * RAD).cos() * (lat2 * RAD).cos() * (d_lon / 2.).sin().powi(2);
    EARTH_RADIUS_M * 2. * a.sqrt().atan2((1. - a).max(0.).sqrt())
}
