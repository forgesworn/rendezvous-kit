//! Spherical helpers matching geohash-kit's geodesy module, plus the encoded
//! polyline format used by Valhalla.

const EARTH_RADIUS_M: f64 = 6_371_000.;
const RAD: f64 = std::f64::consts::PI / 180.;

/// Haversine distance in metres between two latitude and longitude pairs.
pub fn distance(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let d_lat = (lat2 - lat1) * RAD;
    let d_lon = (lon2 - lon1) * RAD;
    let a = (d_lat / 2.).sin().powi(2) + (lat1 * RAD).cos() * (lat2 * RAD).cos() * (d_lon / 2.).sin().powi(2);
    EARTH_RADIUS_M * 2. * a.sqrt().atan2((1. - a).max(0.).sqrt())
}

/// Initial great circle bearing in degrees clockwise from north.
pub fn bearing(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (lat, end, dx) = (lat1 * RAD, lat2 * RAD, (lon2 - lon1) * RAD);
    let angle = (dx.sin() * end.cos()).atan2(lat.cos() * end.sin() - lat.sin() * end.cos() * dx.cos());
    (angle / RAD + 360.) % 360.
}

/// Eight-point compass name for a bearing, as used in rejoin directions.
pub fn compass(heading: f64) -> &'static str {
    const NAMES: [&str; 8] = [
        "north",
        "north-east",
        "east",
        "south-east",
        "south",
        "south-west",
        "west",
        "north-west",
    ];
    // Math.round rounds halves upwards, unlike f64::round for negatives.
    NAMES[((heading / 45. + 0.5).floor() as usize) % 8]
}

/// Decode an encoded polyline into latitude-first points.
pub fn decode_polyline(encoded: &str, precision: f64) -> Result<Vec<[f64; 2]>, &'static str> {
    let bytes = encoded.as_bytes();
    let mut points = Vec::new();
    let (mut lat, mut lon, mut at) = (0i64, 0i64, 0usize);
    let next = |at: &mut usize| -> Result<i64, &'static str> {
        let (mut result, mut shift) = (0i64, 0u32);
        loop {
            // A longitude change of 360 degrees fits in six five-bit groups.
            if shift >= 30 {
                return Err("Invalid polyline");
            }
            let byte = *bytes.get(*at).ok_or("Truncated polyline")? as i64 - 63;
            *at += 1;
            if !(0..64).contains(&byte) {
                return Err("Invalid polyline");
            }
            result |= (byte & 0x1f) << shift;
            shift += 5;
            if byte < 0x20 {
                break;
            }
        }
        Ok(if result & 1 != 0 { !(result >> 1) } else { result >> 1 })
    };
    while at < bytes.len() {
        lat += next(&mut at)?;
        lon += next(&mut at)?;
        let point = [lat as f64 / precision, lon as f64 / precision];
        if !(-90.0..=90.0).contains(&point[0]) || !(-180.0..=180.0).contains(&point[1]) {
            return Err("Polyline outside the globe");
        }
        points.push(point);
    }
    if points.len() < 2 {
        return Err("Incomplete route shape");
    }
    Ok(points)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_the_reference_polyline() {
        // Google's documented example at precision 5.
        let points = decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 1e5).unwrap();
        assert_eq!(points, vec![[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
        assert!(decode_polyline("_p~iF", 1e5).is_err());
        assert!(decode_polyline("_p~iF~ps|U", 1e5).is_err());
        assert!(decode_polyline("\u{7f}", 1e5).is_err());
    }

    #[test]
    fn spherical_helpers() {
        // One degree of latitude on the mean sphere.
        assert!((distance(0., 0., 1., 0.) - 111_194.93).abs() < 0.01);
        assert!((bearing(0., 0., 0., 1.) - 90.).abs() < 1e-9);
        assert_eq!(compass(22.4), "north");
        assert_eq!(compass(22.5), "north-east");
        assert_eq!(compass(359.), "north");
    }
}
