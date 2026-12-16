package dev.forgesworn.navigation.app

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.View
import java.util.zip.GZIPInputStream
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min

// Views drawn in code: the design tokens, turn glyphs and the route map.

/** The design tokens, from res/values/colors.xml and its night twin. The build makes no R class, so they are looked up by name. */
object Pal {
    fun of(context: Context, name: String): Int {
        val resources = context.resources
        val pkg = resources.getResourcePackageName(context.applicationInfo.icon)
        val id = resources.getIdentifier(name, "color", pkg)
        return if (id != 0) context.getColor(id) else Color.MAGENTA
    }
}

/** A pill or rounded rectangle with a ripple, for every button, chip and card. */
fun shape(context: Context, fill: String?, edge: String? = null, edgeDp: Int = 1, radiusDp: Int = 999, ripple: String? = null): android.graphics.drawable.Drawable {
    val d = context.resources.displayMetrics.density
    val body = GradientDrawable().apply {
        cornerRadius = radiusDp * d
        if (fill != null) setColor(Pal.of(context, fill)) else setColor(Color.TRANSPARENT)
        if (edge != null) setStroke((edgeDp * d).toInt().coerceAtLeast(1), Pal.of(context, edge))
    }
    val tint = Pal.of(context, ripple ?: "outline")
    return RippleDrawable(ColorStateList.valueOf((tint and 0x00FFFFFF) or 0x33000000), body, null)
}

/**
 * A turn glyph on the 32 grid, scaled to its box. It is always left to right:
 * a mirrored layout must not turn a right turn into a left one.
 */
class TurnView(context: Context) : View(context) {
    private var glyph: Glyph? = null
    private var shapeName: String? = null
    private var colour = Color.WHITE
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        textAlign = Paint.Align.CENTER
        isFakeBoldText = true
    }
    private val cache = HashMap<String, Path>()

    init {
        layoutDirection = LAYOUT_DIRECTION_LTR
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Show the glyph for a manoeuvre, or the named shape (the off-route mark, for one). */
    fun show(g: Glyph?, colourName: String, shape: String? = null) {
        glyph = g
        shapeName = shape
        colour = Pal.of(context, colourName)
        invalidate()
    }

    private fun path(name: String): Path = cache.getOrPut(name) { parse(GLYPH_PATHS.getValue(name)) }

    override fun onDraw(canvas: Canvas) {
        val name = shapeName ?: glyph?.shape ?: return
        val box = min(width, height).toFloat()
        val k = box / 32f
        stroke.color = colour
        canvas.save()
        canvas.translate((width - box) / 2f, (height - box) / 2f)
        canvas.scale(k, k)
        if (glyph?.mirror == true && shapeName == null) {
            canvas.translate(32f, 0f)
            canvas.scale(-1f, 1f)
        }
        // Paint widths scale with the canvas, so draw at the unit stroke.
        stroke.strokeWidth = 3f
        canvas.drawPath(path(name), stroke)
        canvas.restore()
        val count = glyph?.count
        if (count != null && box >= dp(36)) {
            text.color = colour
            text.textSize = 0.36f * box
            canvas.drawText(count.toString(), width / 2f, height / 2f - (text.descent() + text.ascent()) / 2f, text)
        }
    }

    private fun dp(n: Int) = n * resources.displayMetrics.density

    companion object {
        /** An absolute M, L, Q and C path, as the glyph tables write them. */
        fun parse(d: String): Path {
            val path = Path()
            val tokens = Regex("[MLQC]|-?[0-9.]+").findAll(d).map { it.value }.toList()
            var i = 0
            fun n() = tokens[i++].toFloat()
            while (i < tokens.size) {
                when (tokens[i++]) {
                    "M" -> path.moveTo(n(), n())
                    "L" -> path.lineTo(n(), n())
                    "Q" -> path.quadTo(n(), n(), n(), n())
                    "C" -> path.cubicTo(n(), n(), n(), n(), n(), n())
                }
            }
            return path
        }
    }
}

/** The lanes at the junction ahead, left to right in the road's own order whatever the
 *  language: preferred lanes filled in guide_arrow, lanes also possible outlined in it, and
 *  the rest outlined faintly with muted arrows. One image to TalkBack, read from [show]'s words. */
class LaneRowView(context: Context) : View(context) {
    private var lanes: List<Lane> = emptyList()
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val cache = HashMap<String, Path>()
    private val box = RectF()
    private val place = Matrix()
    private val drawn = Path()

    init {
        layoutDirection = LAYOUT_DIRECTION_LTR
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    fun show(lanes: List<Lane>, described: String) {
        if (lanes == this.lanes && described == contentDescription) return
        this.lanes = lanes
        contentDescription = described
        requestLayout()
        invalidate()
    }

    private fun dp(n: Float) = n * resources.displayMetrics.density

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val want = lanes.size * dp(36f) + max(0, lanes.size - 1) * dp(4f)
        setMeasuredDimension(resolveSize(want.toInt(), widthSpec), resolveSize(dp(44f).toInt(), heightSpec))
    }

    override fun onDraw(canvas: Canvas) {
        val n = lanes.size
        if (n == 0) return
        val gap = dp(4f)
        // Tiles narrow when the row does not fit, and never widen.
        val w = min(dp(36f), (width - (n - 1) * gap) / n)
        val h = min(dp(44f), height.toFloat())
        val radius = dp(8f)
        // The arrows' 32 x 36 grid in a 28 x 32 box, as on the web.
        val k = min(w * 28f / 36f / 32f, h * 32f / 44f / 36f)
        for ((i, lane) in lanes.withIndex()) {
            val x = i * (w + gap)
            box.set(x, 0f, x + w, h)
            when (laneKind(lane)) {
                "preferred" -> {
                    fill.color = Pal.of(context, "guide_arrow")
                    canvas.drawRoundRect(box, radius, radius, fill)
                    stroke.color = Pal.of(context, "guide_panel")
                }
                "possible" -> {
                    edge.color = Pal.of(context, "guide_arrow")
                    edge.strokeWidth = dp(2f)
                    box.inset(dp(1f), dp(1f))
                    canvas.drawRoundRect(box, radius, radius, edge)
                    stroke.color = Pal.of(context, "guide_ink")
                }
                else -> {
                    edge.color = Pal.of(context, "guide_divider")
                    edge.strokeWidth = dp(1f)
                    box.inset(dp(0.5f), dp(0.5f))
                    canvas.drawRoundRect(box, radius, radius, edge)
                    stroke.color = Pal.of(context, "guide_muted")
                }
            }
            for (mark in laneMarks(lane)) {
                drawn.set(cache.getOrPut(mark.shape) { TurnView.parse(LANE_ARROWS.getValue(mark.shape)) })
                place.reset()
                if (mark.mirror) place.setScale(-1f, 1f, 16f, 0f)
                place.postScale(k, k)
                place.postTranslate(x + (w - 32f * k) / 2f, (h - 36f * k) / 2f)
                drawn.transform(place)
                stroke.strokeWidth = (if (mark.thin) 1.6f else 3.2f) * k
                canvas.drawPath(drawn, stroke)
            }
        }
    }
}

/** Route data for the map; points are latitude first. */
/** A traffic report's pin: where it meets the route, and its kind (works, or an event). */
class Pin(val lat: Double, val lon: Double, val kind: String)

/** A stop's marker: where it is, and its number from 1 in travel order. */
class StopMark(val lat: Double, val lon: Double, val number: Int)

class MapData(
    val routes: List<DoubleArray> = emptyList(),
    /** A trip draws every leg in the route colour, with no alternatives. */
    val all: Boolean = false,
    val stops: List<StopMark> = emptyList(),
    val selected: Int = 0,
    val start: DoubleArray? = null,
    val end: DoubleArray? = null,
    val position: DoubleArray? = null,
    val away: Boolean = false,
    val follow: Boolean = false,
    val land: Boolean = false,
    val pins: List<Pin> = emptyList(),
    /** When the position was read, in milliseconds, for the follow camera's speed and course. */
    val time: Long = 0L,
)

/** The colour name for a report of this kind. */
fun reportColour(kind: String) = if (kind == "works") "map_works" else "map_event"

/** A report's triangle, the shape of its pin on the map, for the chip and the list. */
class Triangle(private val colour: Int, private val size: Int) : android.graphics.drawable.Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    override fun getIntrinsicWidth() = size
    override fun getIntrinsicHeight() = size
    override fun draw(canvas: Canvas) {
        val k = size / 20f
        paint.color = colour
        val p = Path().apply { moveTo(10 * k, 2 * k); lineTo(19 * k, 18 * k); lineTo(1 * k, 18 * k); close() }
        canvas.drawPath(p, paint)
    }
    override fun setAlpha(alpha: Int) { paint.alpha = alpha }
    override fun setColorFilter(filter: android.graphics.ColorFilter?) { paint.colorFilter = filter }
    @Deprecated("Required by Drawable") override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
}

/**
 * The tile-free route map, drawn from the route geometry alone, so drawing it
 * reveals nothing. Same projection and layers as web/map.js.
 */
class RouteMapView(context: Context, private val guidance: Boolean = false) : View(context) {
    var data = MapData()
        set(value) {
            field = value
            invalidate()
        }
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

    init {
        // Announced once as "Route map"; hidden from the screen reader during guidance.
        contentDescription = "Route map"
        importantForAccessibility = if (guidance) IMPORTANT_FOR_ACCESSIBILITY_NO else IMPORTANT_FOR_ACCESSIBILITY_YES
    }

    private fun c(name: String) = Pal.of(context, name)
    private val density get() = resources.displayMetrics.density

    override fun onDraw(canvas: Canvas) {
        val d = data
        val w = width.toFloat()
        val h = height.toFloat()
        val background = c(if (guidance) "guide_canvas" else "surface")
        canvas.drawColor(background)
        var south = 90.0; var north = -90.0; var west = 180.0; var east = -180.0
        var any = false
        fun extend(lat: Double, lon: Double) {
            any = true
            south = min(south, lat); north = max(north, lat); west = min(west, lon); east = max(east, lon)
        }
        val position = d.position
        if (d.follow && position != null) {
            // About 700 m across, centred on the position.
            val dLat = 0.0032
            val dLon = dLat / cos(Math.toRadians(position[0]))
            extend(position[0] - dLat, position[1] - dLon)
            extend(position[0] + dLat, position[1] + dLon)
        } else {
            for (r in d.routes) for (i in r.indices step 2) extend(r[i], r[i + 1])
            d.start?.let { extend(it[0], it[1]) }
            d.end?.let { extend(it[0], it[1]) }
            for (m in d.stops) extend(m.lat, m.lon)
            if (any && north - south < 0.01 && east - west < 0.01) {
                extend(south - 0.005, west - 0.008)
                extend(north + 0.005, east + 0.008)
            }
        }
        if (!any) { south = 49.8; north = 59.5; west = -8.6; east = 2.1 }
        val midLat = (south + north) / 2
        val scaleX = cos(Math.toRadians(midLat))
        val pad = 28f * density
        val spanX = max(1e-6, (east - west) * scaleX)
        val spanY = max(1e-6, north - south)
        val k = min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY)
        val cx = (west + east) / 2
        fun x(lon: Double) = (w / 2 + (lon - cx) * scaleX * k).toFloat()
        fun y(lat: Double) = (h / 2 - (lat - midLat) * k).toFloat()

        if (d.land && d.routes.isEmpty()) {
            fill.color = c("map_land")
            for (polygon in Land.polygons(context)) {
                if (polygon.east < west - 5 || polygon.west > east + 5 || polygon.north < south - 5 || polygon.south > north + 5) continue
                val p = Path()
                for (ring in polygon.rings) {
                    for (j in ring.indices step 2) if (j == 0) p.moveTo(x(ring[j]), y(ring[j + 1])) else p.lineTo(x(ring[j]), y(ring[j + 1]))
                    p.close()
                }
                canvas.drawPath(p, fill)
            }
        }
        fun route(r: DoubleArray): Path {
            val points = r.size / 2
            val step = if (points <= 1500) 1.0 else (points - 1).toDouble() / 1499
            val p = Path()
            var n = 0
            var at = 0.0
            while (n < min(points, 1500)) {
                val i = min(points - 1, Math.round(at).toInt())
                if (n == 0) p.moveTo(x(r[i * 2 + 1]), y(r[i * 2])) else p.lineTo(x(r[i * 2 + 1]), y(r[i * 2]))
                n++
                at += step
            }
            return p
        }
        if (d.all) for (r in d.routes) {
            val p = route(r)
            line.color = background; line.strokeWidth = 11 * density
            canvas.drawPath(p, line)
            line.color = c("map_route"); line.strokeWidth = 7 * density
            canvas.drawPath(p, line)
        }
        else d.routes.forEachIndexed { i, r ->
            if (i == d.selected) return@forEachIndexed
            line.color = c("map_route_alt"); line.alpha = 204; line.strokeWidth = 5 * density
            canvas.drawPath(route(r), line)
            line.alpha = 255
        }
        if (!d.all) d.routes.getOrNull(d.selected)?.let { r ->
            val p = route(r)
            line.color = background; line.strokeWidth = 11 * density
            canvas.drawPath(p, line)
            line.color = c("map_route"); line.strokeWidth = 7 * density
            canvas.drawPath(p, line)
        }
        for (pin in d.pins) {
            // Pinned where the report meets the route, as the web draws it.
            val px = x(pin.lon); val py = y(pin.lat)
            val mark = Path().apply { moveTo(px, py - 11 * density); lineTo(px + 10 * density, py + 7 * density); lineTo(px - 10 * density, py + 7 * density); close() }
            fill.color = c(reportColour(pin.kind))
            canvas.drawPath(mark, fill)
            line.color = background; line.strokeWidth = 2 * density
            canvas.drawPath(mark, line)
        }
        d.start?.let {
            fill.color = if (guidance) background else c("surface")
            canvas.drawCircle(x(it[1]), y(it[0]), 7 * density, fill)
            line.color = c("accent"); line.strokeWidth = 4 * density
            canvas.drawCircle(x(it[1]), y(it[0]), 7 * density, line)
        }
        d.end?.let {
            fill.color = c("map_route")
            canvas.drawCircle(x(it[1]), y(it[0]), 9 * density, fill)
            line.color = background; line.strokeWidth = 3 * density
            canvas.drawCircle(x(it[1]), y(it[0]), 9 * density, line)
        }
        // Stops: an accent disc with its number, ringed in the map's own colour.
        val label = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = c("on_accent"); textSize = 12 * density; typeface = android.graphics.Typeface.DEFAULT_BOLD; textAlign = Paint.Align.CENTER }
        for (m in d.stops) {
            val px = x(m.lon); val py = y(m.lat)
            fill.color = c("accent")
            canvas.drawCircle(px, py, 11 * density, fill)
            line.color = background; line.strokeWidth = 3 * density
            canvas.drawCircle(px, py, 11 * density, line)
            canvas.drawText(m.number.toString(), px, py - (label.ascent() + label.descent()) / 2, label)
        }
        if (position != null) {
            val px = x(position[1]); val py = y(position[0])
            fill.color = c("accent"); fill.alpha = 64
            canvas.drawCircle(px, py, 16 * density, fill)
            fill.alpha = 255
            fill.color = c(if (d.away) "danger" else "accent")
            canvas.drawCircle(px, py, 8 * density, fill)
            line.color = if (guidance) background else c("surface"); line.strokeWidth = 3 * density
            canvas.drawCircle(px, py, 8 * density, line)
        }
    }
}

/** The land outline, from the bundled Natural Earth file, read once. */
object Land {
    class Polygon(val rings: List<DoubleArray>, val west: Double, val south: Double, val east: Double, val north: Double)

    private var cached: List<Polygon>? = null

    @Synchronized
    fun polygons(context: Context): List<Polygon> {
        cached?.let { return it }
        val out = ArrayList<Polygon>()
        runCatching {
            val text = GZIPInputStream(context.assets.open("land.json.gz")).use { String(it.readBytes(), Charsets.UTF_8) }
            val features = JSONObject(text).getJSONArray("features")
            for (f in 0 until features.length()) {
                val feature = features.getJSONObject(f)
                val geometry = feature.getJSONObject("geometry")
                val box = feature.optJSONArray("bbox")
                val coords = geometry.getJSONArray("coordinates")
                val polygons = if (geometry.getString("type") == "Polygon") listOf(coords) else (0 until coords.length()).map { coords.getJSONArray(it) }
                for (rings in polygons) {
                    val list = (0 until rings.length()).map { r ->
                        val ring = rings.getJSONArray(r)
                        DoubleArray(ring.length() * 2).also { a ->
                            for (i in 0 until ring.length()) {
                                a[i * 2] = ring.getJSONArray(i).getDouble(0)
                                a[i * 2 + 1] = ring.getJSONArray(i).getDouble(1)
                            }
                        }
                    }
                    out += Polygon(list, box?.getDouble(0) ?: -180.0, box?.getDouble(1) ?: -90.0, box?.getDouble(2) ?: 180.0, box?.getDouble(3) ?: 90.0)
                }
            }
        }
        cached = out
        return out
    }
}

/** Route points from the core's `[lat, lon]` pairs, flattened. */
fun flatten(path: org.json.JSONArray): DoubleArray {
    val out = DoubleArray(path.length() * 2)
    for (i in 0 until path.length()) {
        out[i * 2] = path.getJSONArray(i).getDouble(0)
        out[i * 2 + 1] = path.getJSONArray(i).getDouble(1)
    }
    return out
}

/** A state list that draws [focused] with a 2 dp accent stroke when the view has focus (keyboard and switch access). */
fun withFocus(context: Context, base: android.graphics.drawable.Drawable, radiusDp: Int = 999): android.graphics.drawable.Drawable {
    val d = context.resources.displayMetrics.density
    val ring = GradientDrawable().apply {
        cornerRadius = radiusDp * d
        setColor(Color.TRANSPARENT)
        setStroke((2 * d).toInt(), Pal.of(context, "accent"))
    }
    return android.graphics.drawable.LayerDrawable(arrayOf(base, android.graphics.drawable.StateListDrawable().apply {
        addState(intArrayOf(android.R.attr.state_focused), ring)
        addState(intArrayOf(), GradientDrawable().apply { setColor(Color.TRANSPARENT) })
    }))
}

/** The move-up and move-down arrows on a 24 grid, stroke 2.5, round: `M12 19L12 5M6 11L12 5L18 11` and its twin. */
class ArrowDrawable(private val up: Boolean, private val colour: Int, private val size: Int) : android.graphics.drawable.Drawable() {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    override fun getIntrinsicWidth() = size
    override fun getIntrinsicHeight() = size
    override fun draw(canvas: Canvas) {
        val k = size / 24f
        paint.color = colour
        paint.strokeWidth = 2.5f * k
        val p = Path()
        if (up) {
            p.moveTo(12 * k, 19 * k); p.lineTo(12 * k, 5 * k)
            p.moveTo(6 * k, 11 * k); p.lineTo(12 * k, 5 * k); p.lineTo(18 * k, 11 * k)
        } else {
            p.moveTo(12 * k, 5 * k); p.lineTo(12 * k, 19 * k)
            p.moveTo(6 * k, 13 * k); p.lineTo(12 * k, 19 * k); p.lineTo(18 * k, 13 * k)
        }
        canvas.drawPath(p, paint)
    }
    override fun setAlpha(alpha: Int) { paint.alpha = alpha }
    override fun setColorFilter(filter: android.graphics.ColorFilter?) { paint.colorFilter = filter }
    @Deprecated("Required by Drawable") override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
}

/** A stop's numbered badge, or the destination dot when [number] is 0: 28 across, the app's accent. */
class BadgeView(context: Context, private val number: Int) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
    override fun onDraw(canvas: Canvas) {
        val d = resources.displayMetrics.density
        val cx = width / 2f
        val cy = height / 2f
        if (number == 0) {
            paint.color = Pal.of(context, "map_route")
            canvas.drawCircle(cx, cy, 9 * d, paint)
            return
        }
        paint.color = Pal.of(context, "accent")
        canvas.drawCircle(cx, cy, 14 * d, paint)
        paint.color = Pal.of(context, "on_accent")
        paint.textSize = 14 * d
        paint.typeface = android.graphics.Typeface.DEFAULT_BOLD
        paint.textAlign = Paint.Align.CENTER
        canvas.drawText(number.toString(), cx, cy - (paint.ascent() + paint.descent()) / 2, paint)
    }
}
