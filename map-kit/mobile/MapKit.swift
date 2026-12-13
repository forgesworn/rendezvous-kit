import ForgeMap

/// Rust-backed XYZ addressing for MapLibre Native tile sources.
public enum ForgeMapKit {
    /// Closest fraction along a short road segment, or nil for invalid input.
    public static func projectFraction(_ lat: Double, _ lon: Double, _ aLat: Double, _ aLon: Double, _ bLat: Double, _ bLon: Double) -> Double? {
        let f = map_project(lat, lon, aLat, aLon, bLat, bLon)
        return f.isFinite ? f : nil
    }

    public static func tileAt(_ lat: Double, _ lon: Double, _ zoom: Int32) -> (x: Int, y: Int)? {
        let address = map_tile(lat, lon, zoom)
        guard address >= 0 else { return nil }
        return (Int(address >> 24), Int(address & 0xffffff))
    }
}
