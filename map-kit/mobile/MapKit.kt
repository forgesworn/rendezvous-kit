package dev.forgesworn.map

/** Load libforgesworn_map from the application's native library path. */
object MapKit {
    init { System.loadLibrary("forgesworn_map") }
    @JvmStatic private external fun packed(lat: Double, lon: Double, zoom: Int): Long
    fun tileAt(lat: Double, lon: Double, zoom: Int): Pair<Int, Int> {
        val address = packed(lat, lon, zoom)
        require(address >= 0) { "Invalid tile location or zoom" }
        return (address shr 24).toInt() to (address and 0xffffff).toInt()
    }
}
