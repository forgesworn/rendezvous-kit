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

    fun tileAt(lat: Double, lon: Double, zoom: Int): Pair<Int, Int> {
        val address = packed(lat, lon, zoom)
        require(address >= 0) { "Invalid tile location or zoom" }
        return (address shr 24).toInt() to (address and 0xffffff).toInt()
    }
}
