import ForgeMap

/// Rust-backed XYZ addressing for MapLibre Native tile sources.
public enum ForgeMapKit {
    /// Closest fraction along a short road segment, or nil for invalid input.
    public static func projectFraction(_ lat: Double, _ lon: Double, _ aLat: Double, _ aLon: Double, _ bLat: Double, _ bLon: Double) -> Double? {
        let f = map_project(lat, lon, aLat, aLon, bLat, bLon)
        return f.isFinite ? f : nil
    }

    /// Fraction along a screen segment for a fully visible label, or nil if it cannot fit.
    public static func labelFraction(_ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double,
                                     _ viewWidth: Double, _ viewHeight: Double,
                                     _ width: Double, _ height: Double) -> Double? {
        let t = map_label_fraction(x1, y1, x2, y2, viewWidth, viewHeight, width, height)
        return t >= 0 ? t : nil
    }

    /// Centred label in screen units with a clockwise angle in radians.
    public struct LabelBox {
        public let x, y, width, height, angle: Double
        public init(x: Double, y: Double, width: Double, height: Double, angle: Double = 0) {
            self.x = x
            self.y = y
            self.width = width
            self.height = height
            self.angle = angle
        }

        /// True for overlapping labels, nil for invalid coordinates or dimensions.
        public func overlaps(_ other: LabelBox) -> Bool? {
            let result = map_labels_overlap(x, y, width, height, angle, other.x, other.y,
                                            other.width, other.height, other.angle)
            return result >= 0 ? result == 1 : nil
        }
    }

    public static func tileAt(_ lat: Double, _ lon: Double, _ zoom: Int32) -> (x: Int, y: Int)? {
        let address = map_tile(lat, lon, zoom)
        guard address >= 0 else { return nil }
        return (Int(address >> 24), Int(address & 0xffffff))
    }
}
