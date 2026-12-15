package dev.forgesworn.navigation.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.util.JsonReader
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import java.io.InputStreamReader
import kotlin.math.cos
import kotlin.math.min

/** A bundled town's name and position, for the picker's labels. */
class TownLabel(val name: String, val lat: Double, val lon: Double)

/** The bundled towns in Great Britain and Ireland, largest first, read once. */
object TownLabels {
    @Volatile private var cached: List<TownLabel>? = null

    /** Call off the main thread: it reads the whole town list. */
    fun read(context: Context): List<TownLabel> = cached ?: synchronized(this) {
        cached ?: run {
            val bytes = gunzip(context.assets.open("cities.json.gz").use { bounded(it, 8 shl 20, "A place list is too large") }, 16 shl 20)
            val out = ArrayList<TownLabel>()
            JsonReader(InputStreamReader(bytes.inputStream(), Charsets.UTF_8)).use { r ->
                r.beginArray()
                while (r.hasNext()) {
                    r.beginArray()
                    val name = r.nextString()
                    val country = r.nextString()
                    val lat = r.nextDouble()
                    val lon = r.nextDouble()
                    while (r.hasNext()) r.skipValue()
                    r.endArray()
                    if (country == "GB" || country == "IE") out += TownLabel(name, lat, lon)
                }
                r.endArray()
            }
            out
        }.also { cached = it }
    }
}

/**
 * Choosing a point on the tile-free map: the land outline and the bundled
 * town names, drawn on the device, so moving it sends nothing. The pin stays
 * in the middle; the map moves under it. Same projection as web/picker.js.
 */
class PickerMapView(context: Context) : View(context) {
    companion object {
        /** The pin can be used once the view is this narrow: a pixel is then a few metres. */
        const val USABLE_ACROSS = 4000.0
        const val METRES_PER_DEGREE = 111320.0
        /** Custom accessibility action ids, clear of the platform's. */
        private const val MOVE_ACTION = 0x4e617600
        private const val NARROWEST = 150.0
        /** Great Britain and Ireland: the widest view fits these in both directions. */
        private const val SOUTH = 49.8
        private const val NORTH = 60.9
        private const val WEST = -10.6
        private const val EAST = 1.8

        /** Pixels per degree of latitude that fit the isles in a [w] by [h] view. */
        fun fitIsles(w: Int, h: Int): Double {
            val scaleX = cos(Math.toRadians((SOUTH + NORTH) / 2))
            return min(w / ((EAST - WEST) * scaleX), h / (NORTH - SOUTH))
        }
    }

    var towns: List<TownLabel> = emptyList()
        set(value) { field = value; invalidate() }
    /** Points already chosen: latitude, longitude and "start" or "end". */
    var marks: List<Triple<Double, Double, String>> = emptyList()
        set(value) { field = value; invalidate() }
    /** The centre, and pixels per degree of latitude; 0 until the first layout. */
    var lat = (SOUTH + NORTH) / 2
    var lon = (WEST + EAST) / 2
    var k = 0.0
    /** Metres to show across on the first layout; none for the whole isles. */
    var startAcross: Double? = null
    var onMove: (() -> Unit)? = null

    /** The names drawn last, nearest the pin first, for the readout. */
    var near: List<String> = emptyList()
        private set

    private val density get() = resources.displayMetrics.density
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER }
    private val halo = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER; style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND }

    init {
        isFocusable = true
        contentDescription = "Map for choosing a point. Its actions move the map. Typing coordinates in the search field is another way."
    }

    /** TalkBack's actions: a quarter of the view at a time; the readout then says the new point. */
    private val moves = listOf("Move north" to floatArrayOf(0f, 0.25f), "Move south" to floatArrayOf(0f, -0.25f), "Move east" to floatArrayOf(-0.25f, 0f), "Move west" to floatArrayOf(0.25f, 0f))

    override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        moves.forEachIndexed { i, (name, _) -> info.addAction(android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction(MOVE_ACTION + i, name)) }
    }

    override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
        val move = moves.getOrNull(action - MOVE_ACTION) ?: return super.performAccessibilityAction(action, arguments)
        pan(width * move.second[0], height * move.second[1])
        return true
    }

    private fun c(name: String) = Pal.of(context, name)

    fun across() = if (k > 0) width * METRES_PER_DEGREE / k else Double.MAX_VALUE
    fun ready() = k > 0 && across() <= USABLE_ACROSS

    private fun clamp() {
        if (width == 0 || height == 0) return
        k = k.coerceIn(fitIsles(width, height), width * METRES_PER_DEGREE / NARROWEST)
        lat = lat.coerceIn(SOUTH, NORTH)
        lon = lon.coerceIn(WEST, EAST)
    }

    private fun scaleX() = cos(Math.toRadians(lat))
    fun x(lon2: Double) = (width / 2.0 + (lon2 - lon) * scaleX() * k).toFloat()
    fun y(lat2: Double) = (height / 2.0 - (lat2 - lat) * k).toFloat()
    private fun lonAt(x: Float) = lon + (x - width / 2.0) / (scaleX() * k)
    private fun latAt(y: Float) = lat - (y - height / 2.0) / k

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        if (k == 0.0 && w > 0 && h > 0) k = startAcross?.let { w * METRES_PER_DEGREE / it } ?: fitIsles(w, h)
        clamp()
        moved()
    }

    /** Zoom by [factor], keeping the point under ([fx], [fy]) where it is. */
    fun zoom(factor: Double, fx: Float = width / 2f, fy: Float = height / 2f) {
        val atLat = latAt(fy)
        val atLon = lonAt(fx)
        k *= factor
        clamp()
        lat += atLat - latAt(fy)
        lon += atLon - lonAt(fx)
        clamp()
        moved()
    }

    fun pan(dx: Float, dy: Float) {
        val toLat = latAt(height / 2f - dy)
        val toLon = lonAt(width / 2f - dx)
        lat = toLat
        lon = toLon
        clamp()
        moved()
    }

    private fun moved() {
        invalidate()
        onMove?.invoke()
    }

    private val scaler = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(d: ScaleGestureDetector): Boolean {
            zoom(d.scaleFactor.toDouble(), d.focusX, d.focusY)
            return true
        }
    })
    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent) = true
        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
            pan(-dx, -dy)
            return true
        }
        override fun onDoubleTap(e: MotionEvent): Boolean {
            zoom(2.0, e.x, e.y)
            return true
        }
    })

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        parent?.requestDisallowInterceptTouchEvent(true)
        scaler.onTouchEvent(event)
        if (!scaler.isInProgress) gestures.onTouchEvent(event)
        return true
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        when (keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> pan(width / 8f, 0f)
            KeyEvent.KEYCODE_DPAD_RIGHT -> pan(-width / 8f, 0f)
            KeyEvent.KEYCODE_DPAD_UP -> pan(0f, height / 8f)
            KeyEvent.KEYCODE_DPAD_DOWN -> pan(0f, -height / 8f)
            KeyEvent.KEYCODE_PLUS, KeyEvent.KEYCODE_EQUALS, KeyEvent.KEYCODE_NUMPAD_ADD -> zoom(2.0)
            KeyEvent.KEYCODE_MINUS, KeyEvent.KEYCODE_NUMPAD_SUBTRACT -> zoom(0.5)
            else -> return super.onKeyDown(keyCode, event)
        }
        return true
    }

    override fun onDraw(canvas: Canvas) {
        if (k == 0.0) return
        canvas.drawColor(c("surface"))
        val south = latAt(height.toFloat())
        val north = latAt(0f)
        val west = lonAt(0f)
        val east = lonAt(width.toFloat())
        fill.color = c("map_land")
        for (polygon in Land.polygons(context)) {
            if (polygon.east < west || polygon.west > east || polygon.north < south || polygon.south > north) continue
            val p = Path()
            for (ring in polygon.rings) {
                for (j in ring.indices step 2) if (j == 0) p.moveTo(x(ring[j]), y(ring[j + 1])) else p.lineTo(x(ring[j]), y(ring[j + 1]))
                p.close()
            }
            canvas.drawPath(p, fill)
        }
        // Larger towns first, fewer the wider the view; a name that would overlap one
        // already drawn, the pin or the zoom buttons, or run off the edge, is left out.
        // A name goes above its point, or else below it; a town under the pin is named
        // just below the pin: the place aimed at.
        val cx = width / 2f
        val cy = height / 2f
        val d = density
        // Names grow with the text size, up to a point: past it they would hide the map they name.
        val size = 14f * resources.configuration.fontScale.coerceAtMost(1.5f) * d
        text.textSize = size
        text.color = c("ink")
        halo.textSize = size
        halo.color = c("surface")
        halo.strokeWidth = 4 * d
        val pinBox = floatArrayOf(cx - 14 * d, cy - 36 * d, cx + 14 * d, cy + 4 * d)
        val taken = arrayListOf(pinBox, floatArrayOf(width - 72 * d, 0f, width.toFloat(), 124 * d))
        fun meet(a: FloatArray, b: FloatArray) = a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
        val ranks = min(towns.size.toDouble(), 300 * (k / fitIsles(width, height)).let { it * it }).toInt()
        var labels = 0
        // Some places share a name; the larger one, listed first, is the one named.
        val named = HashSet<String>()
        val drawn = ArrayList<Pair<String, Float>>()
        for (i in 0 until ranks) {
            if (labels >= 40) break
            val town = towns[i]
            if (town.name in named) continue
            if (town.lat < south || town.lat > north || town.lon < west || town.lon > east) continue
            val tx = x(town.lon)
            val ty = y(town.lat)
            val w = text.measureText(town.name) + 12 * d
            val under = meet(floatArrayOf(tx - 3 * d, ty - 3 * d, tx + 3 * d, ty + 3 * d), pinBox)
            val spots = if (under) listOf(cy + 8 * d + size) else listOf(ty - 8 * d, ty + 8 * d + size)
            var placed: Pair<Float, FloatArray>? = null
            for (base in spots) {
                val rect = floatArrayOf(tx - w / 2, base - size - 2 * d, tx + w / 2, base + 6 * d)
                val inside = rect[0] >= 2 * d && rect[2] <= width - 2 * d && rect[1] >= 2 * d && rect[3] <= height - 2 * d
                if (inside && taken.none { meet(rect, it) }) { placed = base to rect; break }
            }
            val (base, rect) = placed ?: continue
            taken += rect
            named += town.name
            drawn += town.name to (tx - cx) * (tx - cx) + (ty - cy) * (ty - cy)
            labels++
            fill.color = c("ink")
            canvas.drawCircle(tx, ty, 3 * d, fill)
            canvas.drawText(town.name, tx, base, halo)
            canvas.drawText(town.name, tx, base, text)
        }
        near = drawn.sortedBy { it.second }.map { it.first }
        for ((mLat, mLon, kind) in marks) {
            fill.color = c(if (kind == "start") "accent" else "map_route")
            canvas.drawCircle(x(mLon), y(mLat), (if (kind == "start") 7 else 9) * density, fill)
        }
        // The pin, its point on the middle of the view.
        val r = 11 * density
        val pin = Path().apply {
            moveTo(cx, cy)
            lineTo(cx - r * 0.8f, cy - r * 1.6f)
            arcTo(cx - r, cy - r * 3f, cx + r, cy - r, 140f, 260f, false)
            close()
        }
        fill.color = c("surface")
        canvas.drawCircle(cx, cy, 3.5f * density, fill)
        fill.color = c("danger")
        canvas.drawPath(pin, fill)
        fill.color = c("surface")
        canvas.drawCircle(cx, cy - r * 2f, r * 0.38f, fill)
        fill.color = c("ink")
        canvas.drawCircle(cx, cy, 2f * density, fill)
    }

    /** The distance shown across, in words: "120 km", "3.2 km", "800 m". */
    fun acrossText(): String {
        val m = across()
        return if (m >= 10000) "${Math.round(m / 1000)} km" else if (m >= 1000) String.format(java.util.Locale.UK, "%.1f km", m / 1000) else "${Math.round(m)} m"
    }
}
