package dev.forgesworn.navigation.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import dev.forgesworn.navigation.NavCore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/** A chosen start or destination. */
data class Place(val name: String, val lat: Double, val lon: Double)

/**
 * What one visit holds, for the life of the process only. Nothing is written
 * to storage, and a refusal is never remembered as consent.
 */
object Visit {
    val work = Executors.newSingleThreadExecutor()
    var to: Place? = null
    var from: Place? = null
    var mode = "drive"
    val avoid = linkedSetOf<String>()
    var towns: NavCore.Towns? = null
    var plan: NavCore.Plan? = null
    var request: JSONObject? = null
    var summary = JSONArray()
    var selected = 0
    var journey: String? = null
    var session: NavCore.Guide? = null
    var info: JSONObject? = null
    var locator: Locator? = null
    var voice: Voice? = null
    var voiceOn = false
    var view = "plan"
    val allowed = HashSet<String>()
}

/**
 * Android host for the navigation core. It wires the screen, consent and
 * platform services to the core and makes no routing or guidance decisions.
 */
class MainActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private val v = Visit
    private lateinit var locator: Locator

    // Plan
    private lateinit var planView: View
    private lateinit var toField: EditText
    private lateinit var fromField: EditText
    private lateinit var toResults: LinearLayout
    private lateinit var fromResults: LinearLayout
    private lateinit var driveOptions: LinearLayout
    private lateinit var find: Button
    private lateinit var status: TextView

    // Routes
    private lateinit var routesView: View
    private lateinit var routesTo: TextView
    private lateinit var routeList: LinearLayout
    private lateinit var stepList: LinearLayout
    private lateinit var routesStatus: TextView

    // Guidance
    private lateinit var guideView: View
    private lateinit var turnDistance: TextView
    private lateinit var turnText: TextView
    private lateinit var then: TextView
    private lateinit var eta: TextView
    private lateinit var remaining: TextView
    private lateinit var guideStatus: TextView
    private lateinit var voiceButton: Button

    private var quiet = false
    private var afterPermission: ((Boolean) -> Unit)? = null
    private val noFix = Runnable { guideStatus.text = "Waiting for a fresh position. Directions are still listed after you stop." }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        locator = v.locator ?: Locator(applicationContext).also { v.locator = it }
        val root = FrameLayout(this)
        planView = scroll(buildPlan())
        routesView = scroll(buildRoutes())
        guideView = buildGuide()
        for (screen in listOf(planView, routesView, guideView)) root.addView(screen, FrameLayout.LayoutParams(MATCH, MATCH))
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        setContentView(root)
        restore()
    }

    // ---------- Formatting ----------
    private fun distance(m: Double) =
        if (m < 1000) "${max(10, (m / 10).roundToInt() * 10)} m"
        else String.format(Locale.UK, if (m < 10_000) "%.1f km" else "%.0f km", m / 1000)

    private fun duration(minutes: Double): String {
        val total = max(1, minutes.roundToInt())
        val h = total / 60
        return if (h > 0) "$h h ${total % 60} min" else "$total min"
    }

    private fun clock(ms: Long) = SimpleDateFormat("HH:mm", Locale.UK).format(Date(ms))

    // ---------- Views ----------
    private fun dp(n: Int) = (n * resources.displayMetrics.density).roundToInt()

    private fun label(text: String = "", size: Float = 16f, bold: Boolean = false, quiet: Boolean = false) = TextView(this).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(colour(if (quiet) android.R.attr.textColorSecondary else android.R.attr.textColorPrimary))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun button(text: String, onClick: () -> Unit) = Button(this).apply {
        this.text = text
        isAllCaps = false
        minHeight = dp(48)
        setOnClickListener { onClick() }
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(16), dp(16), dp(16))
    }

    private fun scroll(content: View) = ScrollView(this).apply {
        isFillViewport = true
        addView(content)
    }

    private fun live(view: TextView) = view.apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    /** A colour from the theme, light or dark. */
    private fun colour(attr: Int): Int {
        val value = TypedValue()
        theme.resolveAttribute(attr, value, true)
        return if (value.resourceId != 0) getColorStateList(value.resourceId).defaultColor else value.data
    }

    /** A route option's outline: thick in the accent colour when chosen. */
    private fun outline(chosen: Boolean) = GradientDrawable().apply {
        cornerRadius = dp(8).toFloat()
        setStroke(dp(if (chosen) 3 else 1), colour(if (chosen) android.R.attr.colorAccent else android.R.attr.textColorSecondary))
        setColor(colour(android.R.attr.colorBackground))
    }

    private fun field(hint: String, which: String) = EditText(this).apply {
        this.hint = hint
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_POSTAL_ADDRESS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        minHeight = dp(48)
        val pending = Runnable { search(which) }
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (quiet) return
                main.removeCallbacks(pending)
                main.postDelayed(pending, 120)
            }
        })
    }

    private fun buildPlan(): View = column().apply {
        addView(label("Navigate", 24f, bold = true))
        addView(label("Where to?").also { it.labelFor = View.generateViewId() })
        toField = field("Town, postcode or coordinates", "to").also { it.id = (getChildAt(childCount - 1) as TextView).labelFor }
        addView(toField)
        toResults = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addView(toResults)
        addView(label("From").also { it.labelFor = View.generateViewId() })
        fromField = field("Town, postcode or coordinates", "from").also { it.id = (getChildAt(childCount - 1) as TextView).labelFor }
        addView(fromField)
        addView(button("Use my location") { useLocation() })
        fromResults = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addView(fromResults)
        addView(label("Travel by", bold = true))
        val modes = RadioGroup(context).apply { orientation = RadioGroup.HORIZONTAL }
        for ((value, text) in listOf("drive" to "Car", "cycle" to "Bike", "walk" to "On foot")) {
            modes.addView(RadioButton(context).apply {
                id = View.generateViewId()
                this.text = text
                minHeight = dp(48)
                isChecked = v.mode == value
                setOnCheckedChangeListener { _, on ->
                    if (on) {
                        v.mode = value
                        driveOptions.visibility = if (value == "drive") View.VISIBLE else View.GONE
                    }
                }
            })
        }
        addView(modes)
        driveOptions = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        for ((value, text) in listOf("tolls" to "Avoid tolls", "motorways" to "Avoid motorways", "ferries" to "Avoid ferries")) {
            driveOptions.addView(CheckBox(context).apply {
                this.text = text
                minHeight = dp(48)
                isChecked = value in v.avoid
                setOnCheckedChangeListener { _, on -> if (on) v.avoid.add(value) else v.avoid.remove(value) }
            })
        }
        addView(driveOptions)
        find = button("Find routes") { findRoutes() }
        addView(find)
        status = live(label())
        addView(status)
        addView(label(
            "Positions stay on this device. Postcodes and routes are requested from ${Service.host} only after you agree, " +
                "and each request reveals your IP address. No account, advertising, analytics or tracking.",
            13f,
            quiet = true,
        ))
    }

    private fun buildRoutes(): View = column().apply {
        addView(button("Back") { back() })
        routesTo = label("", 20f, bold = true)
        addView(routesTo)
        routeList = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addView(routeList)
        addView(button("Start") { start() })
        routesStatus = live(label())
        addView(routesStatus)
        addView(label("Directions", bold = true))
        stepList = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        addView(stepList)
    }

    private fun buildGuide(): View = column().apply {
        turnDistance = label("", 34f, bold = true)
        turnText = live(label("", 24f, bold = true))
        then = label("", 18f)
        eta = label("", 18f)
        remaining = label("", 18f)
        guideStatus = live(label())
        for (view in listOf(turnDistance, turnText, then, eta, remaining, guideStatus)) addView(view)
        addView(View(context), LinearLayout.LayoutParams(MATCH, 0, 1f))
        val buttons = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
        voiceButton = button(if (v.voiceOn) "Voice on" else "Voice off") { toggleVoice() }
        buttons.addView(voiceButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        buttons.addView(button("Stop") { stop() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(buttons)
    }

    private fun show(screen: String) {
        v.view = screen
        planView.visibility = if (screen == "plan") View.VISIBLE else View.GONE
        routesView.visibility = if (screen == "routes") View.VISIBLE else View.GONE
        guideView.visibility = if (screen == "guide") View.VISIBLE else View.GONE
        if (screen == "guide") window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    /** Draw what the visit holds after the activity is recreated. */
    private fun restore() {
        quiet = true
        v.to?.let { toField.setText(it.name) }
        v.from?.let { fromField.setText(it.name) }
        quiet = false
        driveOptions.visibility = if (v.mode == "drive") View.VISIBLE else View.GONE
        when {
            v.view == "guide" && v.session != null -> {
                show("guide")
                if (!locator.watching) startWatching()
            }
            v.view == "routes" && v.plan != null -> {
                show("routes")
                renderRoutes()
            }
            else -> show("plan")
        }
    }

    // ---------- Consent ----------
    private fun disclosure(kind: String, arg: String?) = when (kind) {
        "postcode" -> "Look up a postcode" to "Download the postcode list for area $arg from ${Service.host}. Only the area letters are sent; the full postcode is matched on this device. The server also sees your IP address."
        "location" -> "Use your location" to "Read this device’s position to set the start. It stays on this device unless you then ask for routes, which sends the start point."
        "route" -> "Find routes online" to "Send the start and destination to ${Service.host} to calculate road routes. The server receives your IP address and these two points. Repeated requests can reveal your movement. Comparing the routes then happens on this device."
        "follow" -> "Follow with your location" to "Use this device’s position to guide you. Positions are processed on this device and never uploaded. Location stops when you press Stop or arrive."
        else -> error(kind)
    }

    /** Explain each kind of disclosure before its first use in this visit. */
    private fun ask(kind: String, arg: String? = null, then: () -> Unit) {
        val key = if (kind == "postcode") "$kind:$arg" else kind
        if (key in v.allowed) return then()
        val (title, text) = disclosure(kind, arg)
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(text)
            .setPositiveButton("Allow") { _, _ ->
                v.allowed.add(key)
                then()
            }
            .setNegativeButton("Not now") { _, _ -> refused(kind) }
            .setOnCancelListener { refused(kind) }
            .show()
    }

    private fun refused(kind: String) {
        when (kind) {
            "postcode" -> status.text = "Postcode not looked up. Try a town or coordinates."
            "route" -> status.text = "No request sent. Routes need a connection to ${Service.host}."
            "follow" -> routesStatus.text = "Location not used. You can still read the directions below."
        }
    }

    /** Ask Android for precise location only when it is first needed. */
    private fun withLocation(then: (Boolean) -> Unit) {
        if (locator.permitted()) return then(true)
        afterPermission = then
        requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        val then = afterPermission ?: return
        afterPermission = null
        then(locator.permitted())
    }

    // ---------- Search ----------
    private fun results(which: String) = if (which == "to") toResults else fromResults

    private fun choose(which: String, place: Place) {
        if (which == "to") v.to = place else v.from = place
        quiet = true
        (if (which == "to") toField else fromField).setText(place.name)
        quiet = false
        results(which).removeAllViews()
    }

    private fun search(which: String) {
        val input = if (which == "to") toField else fromField
        val list = results(which)
        val q = input.text.toString().trim()
        if (which == "to") v.to = null else v.from = null
        list.removeAllViews()
        if (q.length < 2) return
        val area = parsed(NavCore.postcodeArea(q)) as? String
        if (area != null) {
            list.addView(button("Look up postcode ${q.uppercase(Locale.UK)}") { lookUpPostcode(which, area, q) })
            return
        }
        Visit.work.execute {
            val outcome = runCatching { directory().search(q) }
            main.post {
                if (input.text.toString().trim() != q) return@post
                outcome.onFailure { status.text = it.message ?: "The town list could not be loaded." }
                outcome.onSuccess { text ->
                    val hits = parsed(text) as JSONArray
                    list.removeAllViews()
                    if (hits.length() == 0) list.addView(label("No match in the local directory.", 14f))
                    for (i in 0 until hits.length()) {
                        val hit = hits.getJSONObject(i)
                        val place = Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon"))
                        val hint = hit.optString("hint", "")
                        list.addView(button(if (hint.isEmpty()) place.name else "${place.name}\n$hint") { choose(which, place) })
                    }
                }
            }
        }
    }

    /** The town directory shipped with the app, indexed on first use. */
    private fun directory(): NavCore.Towns = synchronized(Visit) {
        v.towns ?: NavCore.towns(String(gunzip(assets.open("cities.json.gz").use { bounded(it, 8 shl 20, "The town list is too large") }), Charsets.UTF_8))
            .also { v.towns = it }
    }

    private fun lookUpPostcode(which: String, area: String, q: String) = ask("postcode", area) {
        status.text = "Looking up the postcode…"
        Visit.work.execute {
            val outcome = runCatching {
                val pack = gunzip(Service.request("postal/$area.json.gz", limit = 8 shl 20))
                parsed(NavCore.postcodeMatch(String(pack, Charsets.UTF_8), q)) as JSONArray
            }
            main.post {
                outcome.onFailure { status.text = "Postcode lookup failed: ${it.message}" }
                outcome.onSuccess { hits ->
                    if (hits.length() == 0) status.text = "That postcode is not in the list."
                    else {
                        val hit = hits.getJSONObject(0)
                        choose(which, Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon")))
                        status.text = ""
                    }
                }
            }
        }
    }

    private fun useLocation() = ask("location") {
        withLocation { granted ->
            if (!granted) return@withLocation run { status.text = "Precise location was not allowed. Search for a start instead." }
            if (!locator.available) return@withLocation run { status.text = "Location is switched off. Search for a start instead." }
            status.text = "Finding your position…"
            locator.once { fix ->
                if (fix == null) status.text = "No position available. Search for a start instead."
                else {
                    choose("from", Place("Current location", fix.latitude, fix.longitude))
                    status.text = "Start set to your current location."
                }
            }
        }
    }

    // ---------- Routes ----------
    private fun findRoutes() {
        val to = v.to ?: return run { status.text = "Choose a destination from the matches first." }
        val from = v.from ?: return run { status.text = "Choose a start, or use your location." }
        ask("route") {
            val req = JSONObject()
                .put("from", JSONObject().put("lat", from.lat).put("lon", from.lon))
                .put("to", JSONObject().put("lat", to.lat).put("lon", to.lon))
                .put("mode", v.mode)
                .put("alternates", true)
            if (v.mode == "drive" && v.avoid.isNotEmpty()) req.put("avoid", JSONArray(v.avoid.toList()))
            status.text = "Finding routes…"
            find.isEnabled = false
            Visit.work.execute {
                val outcome = runCatching {
                    val body = NavCore.routeRequest(req.toString())
                    parsed(body)
                    val bytes = Service.request("api/route", body, limit = 16 shl 20, timeout = 30_000)
                    NavCore.plan(req.toString(), String(bytes, Charsets.UTF_8))
                }
                main.post {
                    find.isEnabled = true
                    outcome.onSuccess {
                        status.text = ""
                        openPlan(req, it)
                    }
                    outcome.onFailure {
                        status.text = if (it is Service.Offline) "${it.message} Finding a route needs a connection." else "No route: ${reason(it)}"
                    }
                }
            }
        }
    }

    private fun openPlan(req: JSONObject, plan: NavCore.Plan) {
        v.plan?.close()
        v.plan = plan
        v.request = req
        v.summary = parsed(plan.summary()) as JSONArray
        v.selected = 0
        routesStatus.text = ""
        show("routes")
        renderRoutes()
    }

    private fun renderRoutes() {
        val plan = v.plan ?: return
        routesTo.text = "Routes to ${v.to?.name ?: "destination"}"
        routeList.removeAllViews()
        for (i in 0 until v.summary.length()) {
            val route = v.summary.getJSONObject(i)
            val extra = listOfNotNull(
                if (route.getDouble("slowerSeconds") >= 30) "+" + duration(route.getDouble("slowerSeconds") / 60) else null,
                route.getJSONArray("via").let { via -> if (via.length() > 0) "via " + (0 until via.length()).joinToString(", ") { via.getString(it) } else null },
            )
            val tags = listOfNotNull(
                *route.getJSONArray("reasons").let { r -> Array(r.length()) { r.getString(it) } },
                if (route.optBoolean("toll")) "Toll" else null,
                if (route.optBoolean("motorway")) "Motorway" else null,
                if (route.optBoolean("ferry")) "Ferry" else null,
            )
            val lines = listOf(duration(route.getDouble("seconds") / 60) + " · " + distance(route.getDouble("metres"))) + extra.joinToString(" · ").ifEmpty { null }.let { listOfNotNull(it) } + tags.joinToString(" · ").ifEmpty { null }.let { listOfNotNull(it) }
            val option = button(lines.joinToString("\n")) {
                v.selected = i
                renderRoutes()
            }
            option.gravity = Gravity.START or Gravity.CENTER_VERTICAL
            option.isSelected = i == v.selected
            if (Build.VERSION.SDK_INT >= 30) option.stateDescription = if (i == v.selected) "Selected" else "Not selected"
            option.background = outline(i == v.selected)
            option.setTextColor(colour(android.R.attr.textColorPrimary))
            option.setPadding(dp(16), dp(12), dp(16), dp(12))
            routeList.addView(option, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(4), 0, dp(4)) })
        }
        val journey = plan.journey(v.selected, v.to?.name ?: "Destination")
        stepList.removeAllViews()
        val guide = runCatching { NavCore.guide(journey) }.getOrNull() ?: return
        try {
            val steps = (parsed(guide.info()) as JSONObject).getJSONArray("steps")
            for (i in 0 until steps.length()) {
                val step = steps.getJSONObject(i)
                stepList.addView(label(step.getString("text") + "  " + distance(step.getDouble("metres")), 15f))
            }
        } finally {
            guide.close()
        }
    }

    private fun back() {
        stopGuidance()
        v.plan?.close()
        v.plan = null
        show("plan")
    }

    // ---------- Guidance ----------
    private fun start() {
        val plan = v.plan ?: return
        val journey = plan.journey(v.selected, v.to?.name ?: "Destination")
        if (runCatching { parsed(journey) }.isFailure) return run { routesStatus.text = "This route cannot be followed." }
        ask("follow") {
            withLocation { granted ->
                if (!granted) return@withLocation run { routesStatus.text = "Precise location was not allowed. You can still read the directions below." }
                if (!locator.available) return@withLocation run { routesStatus.text = "Location is switched off. You can still read the directions below." }
                startGuidance(journey)
            }
        }
    }

    private fun startGuidance(journey: String) {
        stopGuidance()
        val session = runCatching { NavCore.guide(journey) }.getOrElse { return run { routesStatus.text = reason(it) } }
        v.journey = journey
        v.session = session
        val info = parsed(session.info()) as JSONObject
        v.info = info
        show("guide")
        turnDistance.text = ""
        turnText.text = info.getJSONArray("steps").getJSONObject(0).getString("text")
        then.text = ""
        eta.text = "Arrive about " + clock(System.currentTimeMillis() + (info.getDouble("minutes") * 60_000).toLong())
        remaining.text = distance(info.getDouble("metres"))
        guideStatus.text = "Waiting for your position…"
        startWatching()
    }

    private fun startWatching() {
        if (!locator.watch(::onFix)) {
            guideStatus.text = "Location is unavailable. Stop guidance to read the directions."
            return
        }
        waitForFix()
    }

    private fun waitForFix() {
        main.removeCallbacks(noFix)
        main.postDelayed(noFix, 20_000)
    }

    private fun say(text: String) {
        if (v.voiceOn) v.voice?.say(text)
    }

    private fun onFix(lat: Double, lon: Double, accuracy: Double, time: Double) {
        // A fix still queued when location stopped is ignored.
        val session = v.session ?: return
        if (!locator.watching) return
        if (!time.isFinite() || kotlin.math.abs(System.currentTimeMillis() - time) > 20_000) return run { guideStatus.text = "Waiting for a fresh position." }
        waitForFix()
        val out = runCatching { parsed(session.fix(lat, lon, accuracy, time)) as JSONObject }.getOrElse { return run { guideStatus.text = "Waiting for a fresh position." } }
        runCatching { follow(out) }.onFailure { guideStatus.text = "Waiting for a fresh position." }
    }

    private fun follow(out: JSONObject) {
        when (out.getString("state")) {
            "uncertain" -> {
                guideStatus.text = "Low accuracy. Waiting for a clearer position."
                if (out.has("prompt")) say("Waiting for a clearer position.")
            }
            "away" -> {
                val direction = out.getString("direction")
                turnDistance.text = "Off route"
                turnText.text = "Head $direction to rejoin the route."
                then.text = ""
                guideStatus.text = "Head back to the route. A new route is not available in this version."
                if (out.optBoolean("deviation")) say("Off route. Head $direction to rejoin.")
            }
            else -> {
                val until = out.getDouble("until")
                turnDistance.text = if (until > 0) distance(until) else ""
                turnText.text = out.getString("text")
                then.text = out.optJSONObject("next")?.let { "Then " + it.getString("text") } ?: ""
                eta.text = "Arrive about " + clock(System.currentTimeMillis() + (out.getDouble("minutes") * 60_000).toLong())
                remaining.text = distance(out.getDouble("remaining")) + " left"
                guideStatus.text = ""
                if (out.has("prompt")) say(out.getString("speech"))
                if (out.getString("state") == "arrived") arrive()
            }
        }
    }

    private fun arrive() {
        stopLocation()
        val gap = v.info?.optInt("endGap", 0) ?: 0
        turnDistance.text = "Arrived"
        turnText.text = if (gap > 0) "The road route ends here. The destination is about $gap m away. Check access." else "You have arrived."
        then.text = ""
        guideStatus.text = "Location stopped. Nothing about this trip was uploaded or kept."
        say("You have arrived.")
    }

    private fun stopLocation() {
        locator.stop()
        main.removeCallbacks(noFix)
    }

    private fun stopGuidance() {
        stopLocation()
        v.session?.close()
        v.session = null
        v.voice?.stop()
    }

    private fun stop() {
        stopGuidance()
        if (v.plan != null) {
            show("routes")
            renderRoutes()
        } else show("plan")
        routesStatus.text = "Guidance stopped. Location is off."
    }

    private fun toggleVoice() {
        if (v.voiceOn) {
            v.voiceOn = false
            v.voice?.stop()
            voiceButton.text = "Voice off"
            return
        }
        val ready = { usable: Boolean ->
            if (!usable) {
                voiceButton.text = "No offline voice"
                guideStatus.text = "This device has no English on-device voice, so directions stay on screen."
            } else {
                v.voiceOn = true
                voiceButton.text = "Voice on"
            }
        }
        v.voice?.let { return ready(it.usable) }
        voiceButton.text = "Checking voices…"
        v.voice = Voice(applicationContext) { usable -> main.post { ready(usable) } }
    }

    @Deprecated("Back handling for every supported Android version")
    override fun onBackPressed() {
        when (v.view) {
            "guide" -> stop()
            "routes" -> back()
            else -> @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
    }

    override fun onDestroy() {
        // Leaving the app ends guidance; a recreated screen picks it up again.
        if (isFinishing) {
            stopGuidance()
            v.view = if (v.plan != null) "routes" else "plan"
        }
        super.onDestroy()
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
    }
}
