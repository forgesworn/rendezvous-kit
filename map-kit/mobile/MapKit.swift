import ForgeMap

/// Rust-backed XYZ addressing for MapLibre Native tile sources.
public enum ForgeMapKit {
    public static func tileAt(_ lat: Double, _ lon: Double, _ zoom: Int32) -> (x: Int, y: Int)? {
        let address = map_tile(lat, lon, zoom)
        guard address >= 0 else { return nil }
        return (Int(address >> 24), Int(address & 0xffffff))
    }
}
