package dev.forgesworn.map

/** Load libforgesworn_map from the application's native library path. */
object MapKit {
    init { System.loadLibrary("forgesworn_map") }
    @JvmStatic private external fun packed(lat: Double, lon: Double, zoom: Int): Long
    @JvmStatic private external fun projection(lat: Double, lon: Double, aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double
    /** Closest fraction along a short road segment. */
    fun projectFraction(lat: Double, lon: Double, aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
        val result = projection(lat, lon, aLat, aLon, bLat, bLon)
        require(result.isFinite()) { "Invalid road coordinates" }
        return result
    }

    @JvmStatic private external fun anchor(x1: Double, y1: Double, x2: Double, y2: Double,
        viewWidth: Double, viewHeight: Double, width: Double, height: Double): Double
    @JvmStatic private external fun intersection(x1: Double, y1: Double, w1: Double, h1: Double, a1: Double,
        x2: Double, y2: Double, w2: Double, h2: Double, a2: Double): Int

    /** Fraction along a screen segment for a fully visible label, or null if it cannot fit. */
    fun labelFraction(x1: Double, y1: Double, x2: Double, y2: Double,
        viewWidth: Double, viewHeight: Double, width: Double, height: Double): Double? =
        anchor(x1, y1, x2, y2, viewWidth, viewHeight, width, height).takeIf { it >= 0 }

    /** Centred label in screen units with a clockwise angle in radians. */
    data class LabelBox(val x: Double, val y: Double, val width: Double, val height: Double, val angle: Double = 0.0) {
        /** True for overlapping labels, null for invalid coordinates or dimensions. */
        fun overlaps(other: LabelBox): Boolean? {
            val result = intersection(x, y, width, height, angle, other.x, other.y, other.width, other.height, other.angle)
            return if (result < 0) null else result == 1
        }
    }

    fun tileAt(lat: Double, lon: Double, zoom: Int): Pair<Int, Int> {
        val address = packed(lat, lon, zoom)
        require(address >= 0) { "Invalid tile location or zoom" }
        return (address shr 24).toInt() to (address and 0xffffff).toInt()
    }
}
