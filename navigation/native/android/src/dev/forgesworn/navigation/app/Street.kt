package dev.forgesworn.navigation.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import dev.forgesworn.navigation.NavCore
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.android.MapLibre
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapLibreMapOptions
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.module.http.HttpRequestUtil
import org.maplibre.android.offline.OfflineManager
import org.maplibre.android.style.sources.GeoJsonSource
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.min

/**
 * The street map: what is offered, whether the person turned it on for this
 * service, the one request layer MapLibre uses, and the corridor kept for
 * guidance. MapLibre may reach only the paired service, with the key, and
 * never follows a redirect or keeps a tile of its own. While guiding it is
 * switched off from the network altogether.
 */
object Street {
    private const val PREFS = "street"
    private const val TAG = "NavMap"
    /** The most map the corridor may hold, in bytes, counted as written. */
    const val BUDGET = 48L shl 20

    /** Requests the layer turned away, for the check build's counter. */
    val refused = AtomicInteger()
    /** Tile requests that failed, so a screen can say some of the map did not load. */
    val failed = AtomicInteger()
    /** Set when the service refused the key on a tile; no further tile is asked for until the screen is left. */
    @Volatile var keyRefused = false
    @Volatile private var ready = false
    private val main = Handler(Looper.getMainLooper())

    /** What the service said about its tiles, when it offers the schema this app draws. */
    fun tiles(): JSONObject? = Service.info?.optJSONObject("features")?.optJSONObject("tiles")

    /** Offered: a checked service that names street tiles in the schema the style is made for. */
    fun offered() = Service.connected && tiles() != null

    /** On: the person said yes for this service. A refusal is never kept. */
    fun on(context: Context) = offered() && context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("host", null) == Service.host

    fun turnOn(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("host", Service.host).apply()
        keyRefused = false
    }

    fun turnOff(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("host").apply()
    }

    /** Heading up, unless the person chose north up; remembered. */
    fun headingUp(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("headingUp", true)

    fun setHeadingUp(context: Context, up: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("headingUp", up).apply()
    }

    private fun loopback(host: String) = host == "127.0.0.1" || host == "localhost"

    /** The one gate for MapLibre's requests: the paired service's tile path, over https (http to loopback in a check build). */
    private fun allowed(url: okhttp3.HttpUrl): Boolean {
        val base = Service.base ?: return false
        if (keyRefused) return false
        if (url.host != base.host || url.port != (if (base.port > 0) base.port else base.defaultPort)) return false
        if (url.scheme != base.protocol && !(Config.LOOPBACK && loopback(url.host))) return false
        if (url.scheme != "https" && !(Config.LOOPBACK && loopback(url.host))) return false
        return url.encodedPath.startsWith(base.path + "tiles/")
    }

    /** Make MapLibre ready, once: its client, no ambient cache, and a connection only while browsing. */
    @Synchronized fun prepare(context: Context) {
        if (ready) return
        ready = true
        MapLibre.getInstance(context.applicationContext)
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .cache(null)
            .cookieJar(okhttp3.CookieJar.NO_COOKIES)
            .addInterceptor { chain ->
                val request = chain.request()
                val secret = Service.key
                if (keyRefused) throw IOException("The service refused the key")
                if (secret == null || !allowed(request.url)) {
                    refused.incrementAndGet()
                    Log.i(TAG, "refused")
                    throw IOException("Refused")
                }
                val response = try {
                    chain.proceed(request.newBuilder().header("User-Agent", "Navigate").header("Authorization", "Bearer $secret").build())
                } catch (e: IOException) {
                    failed.incrementAndGet()
                    throw e
                }
                if (response.code == 401 || response.code == 403) {
                    keyRefused = true
                    Service.refused = true
                    main.post { Visit.screen?.render() }
                } else if (response.code !in 200..299) failed.incrementAndGet()
                response
            }
            .build()
        HttpRequestUtil.setOkHttpClient(client)
        // MapLibre keeps nothing of its own: the ambient cache is emptied and held at nothing.
        val offline = OfflineManager.getInstance(context.applicationContext)
        offline.setMaximumAmbientCacheSize(0L, object : OfflineManager.FileSourceCallback {
            override fun onSuccess() {}
            override fun onError(message: String) {}
        })
        offline.clearAmbientCache(object : OfflineManager.FileSourceCallback {
            override fun onSuccess() {}
            override fun onError(message: String) {}
        })
    }

    /** MapLibre may reach the network only while not guiding. */
    fun connected(browsing: Boolean) {
        if (ready) MapLibre.setConnected(browsing)
    }

    /** One line a check build's harness reads from the log; nothing in a public build. */
    fun hook(what: String, value: JSONObject) {
        if (Config.LOOPBACK) Log.i(TAG, JSONObject().put("what", what).put("value", value).toString())
    }

    // ---------- The corridor ----------
    private fun root(context: Context) = File(context.noBackupFilesDir, "corridors")

    /** The folder holding the corridor of the guidance in progress. */
    fun folder(context: Context) = File(root(context), "follow")

    fun hasCorridor(context: Context) = File(folder(context), "done").exists()

    /** Put a prepared corridor in place, as the check build's gallery does. */
    fun place(context: Context, files: Map<String, ByteArray>) {
        val dir = folder(context)
        dir.deleteRecursively()
        for ((name, bytes) in files) File(dir, name).also { it.parentFile?.mkdirs() }.writeBytes(bytes)
        File(dir, "done").writeText("done")
    }

    /** How a corridor fetch ended. */
    class Fetched(val failed: Boolean, val written: Long, val coveredMetres: Double?, val squares: Int)

    /**
     * Fetch the squares along [path] ([lat, lon] pairs) in batches of at most 128, one level after another, and
     * keep them in the corridor's folder. Asked once: a failed batch ends it, and nothing is retried.
     */
    fun fetchCorridor(context: Context, path: DoubleArray, cancelled: () -> Boolean): Fetched {
        val dir = folder(context)
        dir.deleteRecursively()
        dir.mkdirs()
        val route = JSONArray()
        for (i in 0 until path.size / 2) route.put(JSONArray().put(path[i * 2]).put(path[i * 2 + 1]))
        val squares = parsed(NavCore.mapCorridor(route.toString())) as JSONArray
        var written = 0L
        var stopped = false
        var failed = false
        var level = -1
        var batch = JSONArray()
        val flush = {
            if (batch.length() > 0 && !failed && !stopped) {
                val body = JSONObject().put("zoom", level).put("tiles", batch).toString()
                try {
                    val records = gunzip(Service.request("api/tiles", body, limit = 24 shl 20, timeout = 60_000), 48 shl 20)
                    var at = 0
                    while (at + 8 <= records.size) {
                        val x = ((records[at].toInt() and 255) shl 8) or (records[at + 1].toInt() and 255)
                        val y = ((records[at + 2].toInt() and 255) shl 8) or (records[at + 3].toInt() and 255)
                        val size = ((records[at + 4].toLong() and 255) shl 24) or ((records[at + 5].toLong() and 255) shl 16) or
                            ((records[at + 6].toLong() and 255) shl 8) or (records[at + 7].toLong() and 255)
                        if (at + 8 + size > records.size) throw IOException("Truncated batch")
                        val tile = gunzip(records.copyOfRange(at + 8, at + 8 + size.toInt()), 8 shl 20)
                        if (written + tile.size > BUDGET) stopped = true
                        else {
                            File(dir, "$level/$x/$y.mvt").also { it.parentFile?.mkdirs() }.writeBytes(tile)
                            written += tile.size
                        }
                        at += 8 + size.toInt()
                    }
                } catch (e: Exception) {
                    failed = true
                }
            }
            batch = JSONArray()
        }
        for (i in 0 until squares.length()) {
            if (cancelled()) return Fetched(true, written, null, 0)
            val q = squares.getJSONArray(i)
            if (q.getInt(0) != level || batch.length() == 128) {
                flush()
                level = q.getInt(0)
            }
            batch.put(JSONArray().put(q.getInt(1)).put(q.getInt(2)))
        }
        flush()
        if (failed) {
            dir.deleteRecursively()
            return Fetched(true, written, null, squares.length())
        }
        File(dir, "done").writeText("done")
        return Fetched(false, written, if (stopped) covered(dir, path) else null, squares.length())
    }

    /** How far along the route the finest level's squares were kept, in metres, when the budget cut the corridor short. */
    private fun covered(dir: File, path: DoubleArray): Double {
        var metres = 0.0
        for (i in 1 until path.size / 2) {
            val lat = path[i * 2]
            val lon = path[i * 2 + 1]
            val n = 1 shl 14
            val x = ((lon + 180) / 360 * n).toInt()
            val y = ((1 - Math.log(Math.tan(Math.toRadians(lat)) + 1 / Math.cos(Math.toRadians(lat))) / Math.PI) / 2 * n).toInt()
            if (!File(dir, "14/$x/$y.mvt").exists()) return metres
            val results = FloatArray(1)
            android.location.Location.distanceBetween(path[i * 2 - 2], path[i * 2 - 1], lat, lon, results)
            metres += results[0]
        }
        return metres
    }

    // ---------- The style ----------
    /** The style for a light or night map, its glyphs from the app's own assets and its tiles from [tiles]. */
    fun style(night: Boolean, tiles: String, textScale: Float): String {
        val source = if (night) MapStyle.NIGHT else MapStyle.DAY
        val json = JSONObject(source.replace("\"" + MapStyle.TEXT_SCALE + "\"", textScale.toString()).replace(MapStyle.GLYPHS, "asset://glyphs/{range}.pbf"))
        json.getJSONObject("sources").getJSONObject("street").put("tiles", JSONArray().put(tiles))
        return json.toString()
    }

    /** The live template for the paired service. */
    fun liveTiles(): String? = Service.base?.takeIf { !it.host.endsWith("example.org") }?.let { it.toString() + "tiles/islands/{z}/{x}/{y}.mvt" }

    /** The corridor's template, read from the device's own files. */
    fun corridorTiles(context: Context) = "file://" + folder(context).absolutePath + "/{z}/{x}/{y}.mvt"

    /** A marker's picture from its path data on the 24 grid: the shape in its colour, its bar and dot in white. */
    fun marker(kind: String, colour: Int, px: Int): Bitmap {
        val shape = JSONObject(MapStyle.MARKERS).getJSONObject(kind)
        val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.scale(px / 24f, px / 24f)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val outline = androidx.core.graphics.PathParser.createPathFromPathData(shape.getString("path"))
        paint.style = Paint.Style.FILL
        paint.color = colour
        canvas.drawPath(outline, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 1.5f
        paint.color = Color.WHITE
        canvas.drawPath(outline, paint)
        paint.style = Paint.Style.FILL
        for (extra in listOf("bar", "dot")) if (shape.has(extra)) canvas.drawPath(androidx.core.graphics.PathParser.createPathFromPathData(shape.getString(extra)), paint)
        return bitmap
    }

    private fun feature(geometry: JSONObject, vararg props: Pair<String, Any>) =
        JSONObject().put("type", "Feature").put("geometry", geometry).put("properties", JSONObject().also { p -> props.forEach { (k, v) -> p.put(k, v) } })

    private fun point(lat: Double, lon: Double) = JSONObject().put("type", "Point").put("coordinates", JSONArray().put(lon).put(lat))

    private fun line(path: DoubleArray): JSONObject {
        val coords = JSONArray()
        for (i in 0 until path.size / 2) coords.put(JSONArray().put(path[i * 2 + 1]).put(path[i * 2]))
        return JSONObject().put("type", "LineString").put("coordinates", coords)
    }

    /** The route lines as GeoJSON with their roles: the chosen one main, the others alt. */
    fun routes(data: MapData): String {
        val features = JSONArray()
        data.routes.forEachIndexed { i, path ->
            if (path.size >= 4) features.put(feature(line(path), "role" to (if (data.all || i == data.selected) "main" else "alt")))
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
    }

    /** The person's marks as GeoJSON: start, destination, stops, reports and the position. */
    fun marks(data: MapData): String {
        val features = JSONArray()
        data.start?.let { features.put(feature(point(it[0], it[1]), "kind" to "start")) }
        data.end?.let { features.put(feature(point(it[0], it[1]), "kind" to "end")) }
        for (s in data.stops) features.put(feature(point(s.lat, s.lon), "kind" to "stop", "number" to s.number))
        for (p in data.pins) features.put(feature(point(p.lat, p.lon), "kind" to (if (p.kind == "works") "works" else "event"), "icon" to (if (p.kind == "works") "works" else "incident")))
        data.position?.let { features.put(feature(point(it[0], it[1]), "kind" to "position", "away" to data.away)) }
        return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
    }

    /** The follow camera's bearing and zoom for one fix, from the core, with its state carried between calls. */
    class Follow {
        private var state: JSONObject? = null
        var bearing = 0.0
            private set
        var zoom = 17.0
            private set

        fun step(now: Long, speed: Double, course: Double?, route: Double?, mode: String, ahead: Double?, reduced: Boolean) {
            val input = JSONObject().put("now", now).put("speed", speed).put("mode", mode).put("reduced", reduced)
            course?.let { input.put("course", it) }
            route?.let { input.put("route", it) }
            ahead?.let { input.put("ahead", it) }
            state?.let { input.put("state", it) }
            val out = parsed(NavCore.mapFollow(input.toString())) as JSONObject
            state = out.getJSONObject("state")
            bearing = out.getDouble("bearing")
            zoom = out.getDouble("zoom")
        }
    }
}

/**
 * One map: the existing drawing underneath, which always shows until street
 * squares arrive and whenever there are none, and a MapLibre view over it that
 * fades in once a road has been drawn. The view is hidden from screen readers.
 */
class MapHolder(context: Context, private val guidance: Boolean) : FrameLayout(context) {
    private val canvas = RouteMapView(context, guidance)
    private var view: MapView? = null
    private var map: MapLibreMap? = null
    private var style: Style? = null
    private var template: String? = null
    private var shownNight = false
    private val handler = Handler(Looper.getMainLooper())
    private var seen = false
    private var camera: DoubleArray? = null
    private var framed: List<DoubleArray>? = null
    private val caption = TextView(context)
    private val recentre = Button(context)
    private val orientation = Button(context)
    private val pill = Button(context)
    private val follow = Street.Follow()
    private var paused = false
    private var touched = 0L
    private var lastFix = 0L
    private var lastPosition: DoubleArray? = null
    private var lastBearing: Double? = null
    private var speed = 0.0
    var headingUp = true
        private set
    /** Where the person's attention is: the street map shows only when [source] says a source exists. */
    var source: () -> String? = { null }
    /** What to say, and where, when the street map is not showing. */
    var onCaption: (String) -> Unit = {}
    var mode = "drive"
    var ahead: () -> Double? = { null }

    var data: MapData = MapData()
        set(value) {
            field = value
            canvas.data = value
            update()
        }

    init {
        addView(canvas, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        headingUp = Street.headingUp(context)
        val d = resources.displayMetrics.density
        caption.apply {
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(Pal.of(context, "ink"))
            background = shape(context, "canvas", "outline", radiusDp = 12)
            setPadding((8 * d).toInt(), (4 * d).toInt(), (8 * d).toInt(), (4 * d).toInt())
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        addView(caption, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply { setMargins((8 * d).toInt(), 0, 0, (8 * d).toInt()) })
        for ((button, label, words) in listOf(Triple(recentre, "Recentre", "Recentre the map"), Triple(orientation, "N", ""))) {
            button.apply {
                text = label
                isAllCaps = false
                setTextColor(Pal.of(context, "accent"))
                background = shape(context, "surface", "outline")
                minWidth = (48 * d).toInt()
                minimumWidth = (48 * d).toInt()
                minHeight = (48 * d).toInt()
                minimumHeight = (48 * d).toInt()
                setPadding((12 * d).toInt(), 0, (12 * d).toInt(), 0)
                visibility = View.GONE
                if (words.isNotEmpty()) contentDescription = words
            }
        }
        pill.apply {
            text = "Street map"
            isAllCaps = false
            setTextColor(Pal.of(context, "accent"))
            background = shape(context, "surface", "outline")
            minHeight = (48 * d).toInt()
            minimumHeight = (48 * d).toInt()
            setPadding((16 * d).toInt(), 0, (16 * d).toInt(), 0)
            visibility = View.GONE
        }
        addView(pill, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END).apply { setMargins(0, (8 * d).toInt(), (8 * d).toInt(), 0) })
        recentre.setOnClickListener { resume() }
        orientation.setOnClickListener {
            headingUp = !headingUp
            Street.setHeadingUp(context, headingUp)
            resume()
        }
        addView(recentre, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, (8 * d).toInt(), (8 * d).toInt()) })
        addView(orientation, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END).apply { setMargins(0, (8 * d).toInt(), (8 * d).toInt(), 0) })
    }

    private fun night() = resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK == android.content.res.Configuration.UI_MODE_NIGHT_YES

    private val reduced get() = android.provider.Settings.Global.getFloat(context.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

    private fun say(text: String) {
        caption.text = text
        caption.visibility = View.VISIBLE
        onCaption(text)
    }

    /** The Street map pill: shown with [onClick] while the street map is offered and off, hidden with null. */
    fun pill(onClick: (() -> Unit)?) {
        pill.visibility = if (onClick == null) View.GONE else View.VISIBLE
        pill.setOnClickListener { onClick?.invoke() }
    }

    fun hideCaption() {
        caption.visibility = View.GONE
    }

    private fun resume() {
        paused = false
        touched = 0L
        recentre.visibility = View.GONE
        place(true)
    }

    private fun pause() {
        if (!guidance || paused) return
        paused = true
        touched = System.currentTimeMillis()
        recentre.visibility = View.VISIBLE
        handler.removeCallbacks(resumer)
        handler.postDelayed(resumer, 15_000)
    }

    private val resumer = Runnable { if (paused && System.currentTimeMillis() - touched >= 15_000) resume() }

    /** Show, update or remove the street map to match what the screen has now. */
    private fun update() {
        val wanted = source()
        if (wanted == null) {
            if (view != null) tearDown()
            return
        }
        if (view == null) create(wanted) else if (wanted != template || night() != shownNight) restyle(wanted)
        else push()
        place(false)
    }

    private fun create(wanted: String) {
        Street.prepare(context)
        template = wanted
        val options = MapLibreMapOptions.createFromAttributes(context)
            .textureMode(true).attributionEnabled(false).logoEnabled(false).compassEnabled(false)
        val v = MapView(context, options)
        v.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        v.alpha = 0f
        v.onCreate(null)
        if (started) v.onStart()
        if (resumed) v.onResume()
        addView(v, 1, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        view = v
        seen = false
        v.getMapAsync { m ->
            map = m
            m.uiSettings.apply {
                isCompassEnabled = false
                isLogoEnabled = false
                isAttributionEnabled = false
                isTiltGesturesEnabled = false
                isRotateGesturesEnabled = guidance
                isDoubleTapGesturesEnabled = true
            }
            m.addOnCameraMoveStartedListener { reason -> if (reason == MapLibreMap.OnCameraMoveStartedListener.REASON_API_GESTURE) pause() }
            m.addOnCameraIdleListener { reportCamera() }
            restyle(wanted)
        }
        v.addOnDidBecomeIdleListener { arrived() }
    }

    private fun restyle(wanted: String) {
        val m = map ?: return
        template = wanted
        shownNight = night()
        val scale = min(resources.configuration.fontScale, 1.5f)
        m.setStyle(Style.Builder().fromJson(Street.style(shownNight, wanted, scale))) { s ->
            style = s
            val px = (24 * resources.displayMetrics.density).toInt()
            s.addImage("works", Street.marker("works", Pal.of(context, "map_works"), px))
            s.addImage("incident", Street.marker("incident", Pal.of(context, "map_event"), px))
            push()
            place(false)
        }
    }

    private fun push() {
        val s = style ?: return
        s.getSourceAs<GeoJsonSource>("routes")?.setGeoJson(Street.routes(data))
        s.getSourceAs<GeoJsonSource>("marks")?.setGeoJson(Street.marks(data))
    }

    /** The fallback shows until a road has been drawn; then the street map fades in over it. */
    private fun arrived() {
        val m = map ?: return
        val v = view ?: return
        val count = roads(m)
        if (count > 0 && !seen) {
            seen = true
            caption.text = "\u00a9 OpenStreetMap contributors"
            caption.visibility = View.VISIBLE
            if (reduced) v.alpha = 1f else v.animate().alpha(1f).setDuration(150).start()
        }
        reportCamera()
        if (!seen) {
            if (Street.keyRefused) return
            if (Street.failed.get() > 0) say("Some of the street map did not load.")
        }
    }

    private fun roads(m: MapLibreMap): Int {
        val box = RectF(0f, 0f, width.toFloat(), height.toFloat())
        return m.queryRenderedFeatures(box, "service", "minor", "c", "b", "a", "trunk", "mway").size
    }

    private fun reportCamera() {
        val m = map ?: return
        val c = m.cameraPosition
        val target = c.target ?: return
        Street.hook("camera", JSONObject().put("lat", target.latitude).put("lon", target.longitude).put("zoom", c.zoom).put("bearing", c.bearing)
            .put("roads", roads(m)).put("connected", MapLibre.isConnected()).put("seen", seen).put("refused", Street.refused.get()))
    }

    /** Frame the whole route, or follow the position. */
    private fun place(force: Boolean) {
        val m = map ?: return
        if (style == null) return
        if (guidance && data.position != null && !paused) return follow(m)
        val key = data.routes.map { it }
        val same = framed != null && framed!!.size == key.size && framed!!.zip(key).all { (a, b) -> a === b || a.contentEquals(b) } && !force
        if (same) return
        framed = key
        val points = ArrayList<DoubleArray>()
        for (path in data.routes) for (i in 0 until path.size / 2) points.add(doubleArrayOf(path[i * 2], path[i * 2 + 1]))
        data.start?.let { points.add(it) }
        data.end?.let { points.add(it) }
        data.position?.let { points.add(it) }
        if (points.isEmpty()) return
        val box = LatLngBounds.Builder()
        for (p in points) box.include(LatLng(p[0], p[1]))
        val pad = (40 * resources.displayMetrics.density).toInt()
        m.setPadding(0, 0, 0, 0)
        val update = if (points.size == 1) CameraUpdateFactory.newLatLngZoom(LatLng(points[0][0], points[0][1]), 15.0) else CameraUpdateFactory.newLatLngBounds(box.build(), pad, pad, pad, pad)
        m.moveCamera(update)
    }

    private fun follow(m: MapLibreMap) {
        val here = data.position ?: return
        val now = if (data.time > 0) data.time else System.currentTimeMillis()
        val before = lastPosition
        var course: Double? = null
        if (before != null && lastFix > 0 && now > lastFix) {
            val out = FloatArray(2)
            android.location.Location.distanceBetween(before[0], before[1], here[0], here[1], out)
            speed = out[0] / ((now - lastFix) / 1000.0)
            if (out[0] > 2f) course = ((out[1].toDouble() % 360) + 360) % 360
        }
        if (now != lastFix) {
            lastPosition = here
            lastFix = now
        }
        val path = data.routes.firstOrNull()
        val route = if (path != null) routeBearing(path, here) else null
        follow.step(now, speed, course ?: lastBearing, route, mode, ahead(), reduced)
        lastBearing = course ?: lastBearing
        val bearing = if (headingUp) follow.bearing else 0.0
        orientation.visibility = View.VISIBLE
        orientation.text = if (headingUp) "N" else "Heading up"
        orientation.contentDescription = if (headingUp) "Heading up. Switch to north up" else "North up. Switch to heading up"
        // The position sits at 70% of the map's height in heading up and at its centre in north up.
        m.setPadding(0, if (headingUp) (height * 0.4).toInt() else 0, 0, 0)
        val to = CameraPosition.Builder().target(LatLng(here[0], here[1])).zoom(follow.zoom).bearing(bearing).tilt(0.0).build()
        if (reduced) m.moveCamera(CameraUpdateFactory.newCameraPosition(to)) else m.easeCamera(CameraUpdateFactory.newCameraPosition(to), 400)
    }

    /** The route's bearing over the next stretch from the point on it nearest [here]. */
    private fun routeBearing(path: DoubleArray, here: DoubleArray): Double? {
        var best = Double.MAX_VALUE
        var at = -1
        for (i in 0 until path.size / 2) {
            val dy = path[i * 2] - here[0]
            val dx = (path[i * 2 + 1] - here[1]) * Math.cos(Math.toRadians(here[0]))
            val d = dy * dy + dx * dx
            if (d < best) { best = d; at = i }
        }
        if (at < 0 || at >= path.size / 2 - 1) return null
        var j = at + 1
        val out = FloatArray(2)
        while (j < path.size / 2 - 1) {
            android.location.Location.distanceBetween(path[at * 2], path[at * 2 + 1], path[j * 2], path[j * 2 + 1], out)
            if (out[0] >= 30f) break
            j++
        }
        android.location.Location.distanceBetween(path[at * 2], path[at * 2 + 1], path[j * 2], path[j * 2 + 1], out)
        return ((out[1].toDouble() % 360) + 360) % 360
    }

    private fun tearDown() {
        view?.let {
            removeView(it)
            it.onPause()
            it.onStop()
            it.onDestroy()
        }
        view = null
        map = null
        style = null
        template = null
        framed = null
        seen = false
        recentre.visibility = View.GONE
        orientation.visibility = View.GONE
    }

    private var started = false
    private var resumed = false

    fun onStart() { started = true; view?.onStart() }
    fun onResume() { resumed = true; view?.onResume() }
    fun onPause() { resumed = false; view?.onPause() }
    fun onStop() { started = false; view?.onStop() }
    fun onLowMemory() { view?.onLowMemory() }
    fun destroy() {
        handler.removeCallbacksAndMessages(null)
        tearDown()
    }

    /** Whether the street map is drawing. */
    val drawing get() = seen

    /** The caption chip's words, for the screen to show once. */
    fun caption(text: String?) {
        if (text == null) hideCaption() else say(text)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        update()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (view != null) place(true)
    }
}
