package dev.forgesworn.navigation.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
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
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/** A chosen start or destination; [at] is when a location fix gave it, else 0. */
data class Place(val name: String, val lat: Double, val lon: Double, val at: Long = 0)

/** What the guidance screen shows, kept so a rebuilt screen can repaint it. */
class GuideText {
    var distance = ""
    var turn = ""
    var then = ""
    var eta = ""
    var remaining = ""
    var status = ""
}

// ---------- Formatting ----------
fun distance(m: Double) =
    if (m < 1000) "${max(10, (m / 10).roundToInt() * 10)} m"
    else String.format(Locale.UK, if (m < 10_000) "%.1f km" else "%.0f km", m / 1000)

fun duration(minutes: Double): String {
    val total = max(1, minutes.roundToInt())
    val h = total / 60
    return if (h > 0) "$h h ${total % 60} min" else "$total min"
}

fun clock(ms: Long): String = SimpleDateFormat("HH:mm", Locale.UK).format(Date(ms))

/**
 * What one visit holds, for the life of the process only, and the guidance
 * itself. Nothing is written to storage, and a refusal is never remembered as
 * consent. Screens come and go (a theme or language change rebuilds them);
 * they draw from here and never own a request or the location.
 */
object Visit {
    val main = Handler(Looper.getMainLooper())
    /** Requests and route decoding, in turn. */
    val work = Executors.newSingleThreadExecutor()
    /** The town directory, never waiting behind a request. */
    val lookup = Executors.newSingleThreadExecutor()
    var screen: MainActivity? = null

    var toText = ""
    var fromText = ""
    var to: Place? = null
    var from: Place? = null
    var mode = "drive"
    val avoid = linkedSetOf<String>()
    var towns: NavCore.Towns? = null
    var plan: NavCore.Plan? = null
    var planTo = ""
    var summary = JSONArray()
    var selected = 0
    var view = "plan"
    val allowed = HashSet<String>()
    var planStatus = ""
    var routesStatus = ""
    var finding = false

    var session: NavCore.Guide? = null
    var info: JSONObject? = null
    var following = false
    var arrived = false
    val guide = GuideText()
    /** The step waiting for Android's permission answer: "location" or "follow". */
    var waitingFor: String? = null
    /** The route to follow once permission is given. */
    var journey: String? = null
    lateinit var locator: Locator
    var voice: Voice? = null
    /** off, checking, on or none (no on-device English voice). */
    var voiceState = "off"
    /** When the app last went to the background, for ending a long-idle visit. */
    var leftAt = 0L

    private fun render() {
        screen?.render()
    }

    private fun renderGuide() {
        screen?.renderGuide()
    }

    /** The location service, made once for the process. */
    fun attach(context: Context) {
        if (!::locator.isInitialized) locator = Locator(context.applicationContext)
    }

    fun choose(which: String, place: Place) {
        if (which == "to") {
            to = place
            toText = place.name
        } else {
            from = place
            fromText = place.name
        }
    }

    /** A new visit after a long absence: consent is asked again and a location start is dropped. */
    fun expire() {
        allowed.clear()
        if ((from?.at ?: 0) > 0) {
            from = null
            fromText = ""
        }
    }

    fun findRoutes(req: JSONObject) {
        finding = true
        planStatus = "Finding routes…"
        val name = to?.name ?: "destination"
        work.execute {
            val outcome = runCatching {
                val body = NavCore.routeRequest(req.toString())
                parsed(body)
                val bytes = Service.request("api/route", body, limit = 16 shl 20, timeout = 30_000)
                NavCore.plan(req.toString(), String(bytes, Charsets.UTF_8))
            }
            main.post {
                finding = false
                outcome.onSuccess { openPlan(it, name) }
                outcome.onFailure {
                    planStatus = if (it is Service.Offline) "${it.message} Finding a route needs a connection." else "No route: ${reason(it)}"
                }
                render()
            }
        }
    }

    private fun openPlan(made: NavCore.Plan, name: String) {
        stopGuidance()
        plan?.close()
        plan = made
        planTo = name
        summary = parsed(made.summary()) as JSONArray
        selected = 0
        planStatus = ""
        routesStatus = ""
        view = "routes"
    }

    fun closePlan() {
        stopGuidance()
        plan?.close()
        plan = null
        routesStatus = ""
        view = "plan"
    }

    fun lookUpPostcode(which: String, area: String, q: String) {
        planStatus = "Looking up the postcode…"
        work.execute {
            val outcome = runCatching {
                val pack = gunzip(Service.request("postal/$area.json.gz", limit = 8 shl 20))
                parsed(NavCore.postcodeMatch(String(pack, Charsets.UTF_8), q)) as JSONArray
            }
            main.post {
                outcome.onFailure { planStatus = "Postcode lookup failed: ${it.message}" }
                outcome.onSuccess { hits ->
                    if (hits.length() == 0) planStatus = "That postcode is not in the list."
                    else {
                        val hit = hits.getJSONObject(0)
                        choose(which, Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon")))
                        planStatus = ""
                    }
                }
                render()
            }
        }
    }

    /** One position for the start, labelled with its time so an old one is recognisable. */
    fun locate() {
        planStatus = "Finding your position…"
        locator.once { lat, lon, ok ->
            if (!ok) planStatus = "No position available. Search for a start instead."
            else {
                val now = System.currentTimeMillis()
                choose("from", Place("Your location at ${clock(now)}", lat, lon, at = now))
                planStatus = "Start set to your location."
            }
            render()
        }
    }

    // ---------- Guidance ----------
    private val noFix = Runnable {
        guide.status = "Waiting for a fresh position. Directions are still listed after you stop."
        renderGuide()
    }

    /** Start following [journey]; returns why it cannot, or null. */
    fun startGuidance(journey: String): String? {
        stopGuidance()
        val made = runCatching { NavCore.guide(journey) }.getOrElse { return reason(it) }
        val details = parsed(made.info()) as JSONObject
        session = made
        info = details
        following = true
        arrived = false
        planStatus = ""
        routesStatus = ""
        guide.distance = ""
        guide.turn = details.getJSONArray("steps").getJSONObject(0).getString("text")
        guide.then = ""
        guide.eta = "Arrive about " + clock(System.currentTimeMillis() + (details.getDouble("minutes") * 60_000).toLong())
        guide.remaining = distance(details.getDouble("metres"))
        guide.status = "Waiting for your position…"
        view = "guide"
        watch()
        return null
    }

    /** Follow the position; also used to resume after the app returns to the foreground. */
    fun watch() {
        if (!locator.watch(::onFix)) {
            guide.status = "Location is unavailable. Stop guidance to read the directions."
            return
        }
        waitForFix()
    }

    private fun waitForFix() {
        main.removeCallbacks(noFix)
        main.postDelayed(noFix, 20_000)
    }

    private fun say(text: String) {
        if (voiceState == "on") voice?.say(text)
    }

    private fun onFix(lat: Double, lon: Double, accuracy: Double, time: Double) {
        // A fix still queued when location stopped is ignored.
        val active = session ?: return
        if (!following || !locator.watching) return
        if (!time.isFinite() || abs(System.currentTimeMillis() - time) > 20_000) {
            guide.status = "Waiting for a fresh position."
            return renderGuide()
        }
        waitForFix()
        val out = runCatching { parsed(active.fix(lat, lon, accuracy, time)) as JSONObject }.getOrNull()
        if (out == null || runCatching { follow(out) }.isFailure) guide.status = "Waiting for a fresh position."
        if (arrived) render() else renderGuide()
    }

    private fun follow(out: JSONObject) {
        when (out.getString("state")) {
            "uncertain" -> {
                guide.status = "Low accuracy. Waiting for a clearer position."
                if (out.has("prompt")) say("Waiting for a clearer position.")
            }
            "away" -> {
                val direction = out.getString("direction")
                guide.distance = "Off route"
                guide.turn = "Head $direction to rejoin the route."
                guide.then = ""
                guide.status = "Head back to the route. A new route is not available in this version."
                if (out.optBoolean("deviation")) say("Off route. Head $direction to rejoin.")
            }
            else -> {
                val until = out.getDouble("until")
                guide.distance = if (until > 0) distance(until) else ""
                guide.turn = out.getString("text")
                guide.then = out.optJSONObject("next")?.let { "Then " + it.getString("text") } ?: ""
                guide.eta = "Arrive about " + clock(System.currentTimeMillis() + (out.getDouble("minutes") * 60_000).toLong())
                guide.remaining = distance(out.getDouble("remaining")) + " left"
                guide.status = ""
                if (out.has("prompt")) say(out.getString("speech"))
                if (out.getString("state") == "arrived") arrive()
            }
        }
    }

    private fun arrive() {
        stopLocation()
        following = false
        arrived = true
        val gap = info?.optInt("endGap", 0) ?: 0
        guide.distance = "Arrived"
        guide.turn = if (gap > 0) "The road route ends here. The destination is about $gap m away. Check access." else "You have arrived."
        guide.then = ""
        guide.status = "Location stopped. Nothing about this trip was uploaded or kept."
        say("You have arrived.")
    }

    fun stopLocation() {
        locator.stop()
        main.removeCallbacks(noFix)
    }

    fun stopGuidance() {
        stopLocation()
        following = false
        arrived = false
        session?.close()
        session = null
        voice?.stop()
    }

    fun toggleVoice(context: Context) {
        when (voiceState) {
            "checking" -> return
            "on" -> {
                voiceState = "off"
                voice?.stop()
            }
            else -> {
                val ready = voice?.takeIf { it.usable }
                if (ready != null) voiceState = "on"
                else {
                    // Look again: a voice may have been installed since.
                    voice?.close()
                    voiceState = "checking"
                    voice = Voice(context.applicationContext) { usable ->
                        main.post {
                            voiceState = if (usable) "on" else "none"
                            if (!usable) guide.status = "This device has no English on-device voice, so directions stay on screen."
                            renderGuide()
                        }
                    }
                }
            }
        }
        renderGuide()
    }
}

/**
 * Android host for the navigation core: it draws what [Visit] holds and
 * passes the person's choices to it. It makes no routing or guidance
 * decisions, and holds no request or location of its own.
 */
class MainActivity : Activity() {
    private val v = Visit

    // Plan
    private lateinit var toField: EditText
    private lateinit var fromField: EditText
    private lateinit var toResults: LinearLayout
    private lateinit var fromResults: LinearLayout
    private lateinit var driveOptions: LinearLayout
    private lateinit var find: Button
    private lateinit var status: TextView

    // Routes
    private lateinit var routesTo: TextView
    private lateinit var routeList: LinearLayout
    private lateinit var stepList: LinearLayout
    private lateinit var routesStatus: TextView

    // Guidance
    private lateinit var turnDistance: TextView
    private lateinit var turnText: TextView
    private lateinit var then: TextView
    private lateinit var eta: TextView
    private lateinit var remaining: TextView
    private lateinit var guideStatus: TextView
    private lateinit var voiceButton: Button

    private lateinit var planView: View
    private lateinit var routesView: View
    private lateinit var guideView: View
    private var quiet = false
    private var dialog: AlertDialog? = null
    /** The plan and selection the routes screen last drew, to redraw only on change. */
    private var drawn: Pair<NavCore.Plan?, Int>? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        v.attach(this)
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
        v.screen = this
        render()
        // Matches are not kept; look again for a field still being typed.
        if (v.to == null && v.toText.trim().length >= 2) search("to")
        if (v.from == null && v.fromText.trim().length >= 2) search("from")
    }

    override fun onStart() {
        super.onStart()
        if (v.leftAt > 0 && System.currentTimeMillis() - v.leftAt > IDLE_VISIT) v.expire()
        v.leftAt = 0
        // Guidance resumes in the foreground; there is no background guidance yet.
        if (v.following && !v.locator.watching) v.watch()
        render()
    }

    override fun onStop() {
        if (!isChangingConfigurations) {
            v.leftAt = System.currentTimeMillis()
            // No location in the background: guidance pauses, and a pending "Use my location" ends.
            if (v.following) {
                v.stopLocation()
                v.guide.status = "Paused while the app was in the background."
            } else if (v.locator.watching) {
                v.locator.stop()
                v.planStatus = ""
            }
        }
        super.onStop()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        dialog = null
        if (v.screen === this) v.screen = null
        if (isFinishing && !isChangingConfigurations) {
            // Leaving the app ends guidance and releases the voice.
            v.stopGuidance()
            if (v.view == "guide") v.view = if (v.plan != null) "routes" else "plan"
            v.voice?.close()
            v.voice = null
            v.voiceState = "off"
        }
        super.onDestroy()
    }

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

    /** Set text only when it changes, so a live region is not announced again. */
    private fun TextView.update(value: String) {
        if (text.toString() != value) text = value
    }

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
        isSaveEnabled = false
        val pending = Runnable { search(which) }
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (quiet) return
                if (which == "to") {
                    v.toText = s.toString()
                    v.to = null
                } else {
                    v.fromText = s.toString()
                    v.from = null
                }
                v.main.removeCallbacks(pending)
                v.main.postDelayed(pending, 120)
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
        val modes = RadioGroup(context).apply {
            orientation = RadioGroup.HORIZONTAL
            id = View.generateViewId()
        }
        addView(label("Travel by", bold = true).also { it.labelFor = modes.id })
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
        addView(label(
            "Town names and postcodes from GeoNames (CC BY 4.0); contains Royal Mail data © Royal Mail copyright and database right 2022. " +
                "Road routes are calculated by Valhalla from © OpenStreetMap contributors data (ODbL 1.0). App code is MIT licensed.",
            12f,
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
        voiceButton = button("Voice off") { v.toggleVoice(this@MainActivity) }
        buttons.addView(voiceButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        buttons.addView(button("Stop") { stop() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        addView(buttons)
    }

    // ---------- Drawing ----------
    private fun setQuietly(field: EditText, value: String) {
        if (field.text.toString() == value) return
        quiet = true
        field.setText(value)
        field.setSelection(value.length)
        quiet = false
    }

    /** Draw everything the visit holds. */
    fun render() {
        setQuietly(toField, v.toText)
        setQuietly(fromField, v.fromText)
        if (v.to != null) toResults.removeAllViews()
        if (v.from != null) fromResults.removeAllViews()
        driveOptions.visibility = if (v.mode == "drive") View.VISIBLE else View.GONE
        find.isEnabled = !v.finding
        status.update(v.planStatus)
        routesStatus.update(v.routesStatus)
        val screen = when {
            v.view == "guide" && v.session != null -> "guide"
            v.view == "routes" && v.plan != null -> "routes"
            else -> "plan"
        }
        planView.visibility = if (screen == "plan") View.VISIBLE else View.GONE
        routesView.visibility = if (screen == "routes") View.VISIBLE else View.GONE
        guideView.visibility = if (screen == "guide") View.VISIBLE else View.GONE
        if (screen == "routes") renderRoutes()
        renderGuide()
    }

    /** Draw the guidance; called on every position. */
    fun renderGuide() {
        val g = v.guide
        turnDistance.update(g.distance)
        turnText.update(g.turn)
        then.update(g.then)
        eta.update(g.eta)
        remaining.update(g.remaining)
        guideStatus.update(g.status)
        voiceButton.text = when (v.voiceState) {
            "on" -> "Voice on"
            "checking" -> "Checking voices…"
            "none" -> "No offline voice"
            else -> "Voice off"
        }
        // The screen stays on only while following.
        if (v.view == "guide" && v.following) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun renderRoutes() {
        val plan = v.plan ?: return
        routesTo.update("Routes to ${v.planTo}")
        if (drawn == plan to v.selected) return
        drawn = plan to v.selected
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
            val lines = listOf(duration(route.getDouble("seconds") / 60) + " · " + distance(route.getDouble("metres"))) +
                listOf(extra.joinToString(" · "), tags.joinToString(" · ")).filter { it.isNotEmpty() }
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
        stepList.removeAllViews()
        val guide = runCatching { NavCore.guide(plan.journey(v.selected, v.planTo)) }.getOrNull() ?: return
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

    // ---------- Consent ----------
    private fun disclosure(kind: String, arg: String?) = when (kind) {
        "postcode" -> "Look up a postcode" to "Download the postcode list for area $arg from ${Service.host}. Only the area letters are sent; the full postcode is matched on this device. The server also sees your IP address."
        "location" -> "Use your location" to "Read this device’s position to set the start. It stays on this device unless you then ask for routes, which sends the start point."
        "route" -> "Find routes online" to "Send the start and destination to ${Service.host} to calculate road routes. The server receives your IP address and these two points. Repeated requests can reveal your movement. Comparing the routes then happens on this device."
        "follow" -> "Follow with your location" to "Use this device’s position to guide you. Positions are processed on this device and never uploaded. Location stops when you press Stop, arrive or leave the app."
        else -> error(kind)
    }

    /** Explain each kind of disclosure before its first use in this visit. */
    private fun ask(kind: String, arg: String? = null, then: () -> Unit) {
        val key = if (kind == "postcode") "$kind:$arg" else kind
        if (key in v.allowed) return then()
        val (title, text) = disclosure(kind, arg)
        dialog?.dismiss()
        dialog = AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(text)
            .setPositiveButton("Continue") { _, _ ->
                v.allowed.add(key)
                then()
            }
            .setNegativeButton("Not now") { _, _ -> refused(kind) }
            .setOnCancelListener { refused(kind) }
            .show()
    }

    private fun refused(kind: String) {
        when (kind) {
            "postcode" -> v.planStatus = "Postcode not looked up. Try a town or coordinates."
            "route" -> v.planStatus = "No request sent. Routes need a connection to ${Service.host}."
            "follow" -> v.routesStatus = "Location not used. You can still read the directions below."
        }
        render()
    }

    /** Ask Android for precise location only when it is first needed. */
    private fun withLocation(kind: String) {
        if (v.locator.permitted()) return proceed(kind, true)
        v.waitingFor = kind
        requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        val kind = v.waitingFor ?: return
        v.waitingFor = null
        proceed(kind, v.locator.permitted())
    }

    /** Continue a step once Android has answered for location. */
    private fun proceed(kind: String, granted: Boolean) {
        val available = v.locator.available
        when (kind) {
            "location" -> when {
                !granted -> v.planStatus = "Precise location was not allowed. Search for a start instead."
                !available -> v.planStatus = "Location is switched off. Search for a start instead."
                else -> v.locate()
            }
            "follow" -> {
                val journey = v.journey ?: return
                when {
                    !granted -> v.routesStatus = "Precise location was not allowed. You can still read the directions below."
                    !available -> v.routesStatus = "Location is switched off. You can still read the directions below."
                    else -> v.startGuidance(journey)?.let { v.routesStatus = it }
                }
            }
        }
        render()
    }

    // ---------- Search ----------
    private fun results(which: String) = if (which == "to") toResults else fromResults

    private fun choose(which: String, place: Place) {
        v.choose(which, place)
        results(which).removeAllViews()
        render()
    }

    private fun search(which: String) {
        val input = if (which == "to") toField else fromField
        val list = results(which)
        val q = input.text.toString().trim()
        list.removeAllViews()
        if (q.length < 2) return
        val area = parsed(NavCore.postcodeArea(q)) as? String
        if (area != null) {
            list.addView(button("Look up postcode ${q.uppercase(Locale.UK)}") { lookUpPostcode(which, area, q) })
            return
        }
        val assets = assets
        Visit.lookup.execute {
            val outcome = runCatching { directory(assets).search(q) }
            v.main.post { v.screen?.showMatches(which, q, outcome) }
        }
    }

    private fun showMatches(which: String, q: String, outcome: Result<String>) {
        val input = if (which == "to") toField else fromField
        if (input.text.toString().trim() != q || (if (which == "to") v.to else v.from) != null) return
        val list = results(which)
        list.removeAllViews()
        outcome.onFailure { status.update(it.message ?: "The town list could not be loaded.") }
        outcome.onSuccess { text ->
            val hits = parsed(text) as JSONArray
            if (hits.length() == 0) list.addView(label("No match in the local directory.", 14f))
            for (i in 0 until hits.length()) {
                val hit = hits.getJSONObject(i)
                val place = Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon"))
                val hint = hit.optString("hint", "")
                list.addView(button(if (hint.isEmpty()) place.name else "${place.name}\n$hint") { choose(which, place) })
            }
        }
    }

    /** The town directory shipped with the app, indexed on first use. */
    private fun directory(assets: android.content.res.AssetManager): NavCore.Towns = synchronized(Visit) {
        v.towns ?: NavCore.towns(String(gunzip(assets.open("cities.json.gz").use { bounded(it, 8 shl 20, "The town list is too large") }), Charsets.UTF_8))
            .also { v.towns = it }
    }

    private fun lookUpPostcode(which: String, area: String, q: String) = ask("postcode", area) {
        v.lookUpPostcode(which, area, q)
        render()
    }

    private fun useLocation() = ask("location") { withLocation("location") }

    // ---------- Routes ----------
    private fun findRoutes() {
        val to = v.to ?: return run { v.planStatus = "Choose a destination from the matches first."; render() }
        val from = v.from ?: return run { v.planStatus = "Choose a start, or use your location."; render() }
        if (from.at > 0 && System.currentTimeMillis() - from.at > STALE_START) {
            v.from = null
            v.fromText = ""
            v.planStatus = "Your location from ${clock(from.at)} is out of date. Use your location again, or search for a start."
            return render()
        }
        ask("route") {
            val req = JSONObject()
                .put("from", JSONObject().put("lat", from.lat).put("lon", from.lon))
                .put("to", JSONObject().put("lat", to.lat).put("lon", to.lon))
                .put("mode", v.mode)
                .put("alternates", true)
            if (v.mode == "drive" && v.avoid.isNotEmpty()) req.put("avoid", JSONArray(v.avoid.toList()))
            v.findRoutes(req)
            render()
        }
    }

    private fun back() {
        v.closePlan()
        render()
    }

    // ---------- Guidance ----------
    private fun start() {
        val plan = v.plan ?: return
        val journey = plan.journey(v.selected, v.planTo)
        if (runCatching { parsed(journey) }.isFailure) return run { v.routesStatus = "This route cannot be followed."; render() }
        v.journey = journey
        ask("follow") { withLocation("follow") }
    }

    private fun stop() {
        v.stopGuidance()
        v.view = if (v.plan != null) "routes" else "plan"
        v.routesStatus = "Guidance stopped. Location is off."
        render()
    }

    @Deprecated("Back handling for every supported Android version")
    override fun onBackPressed() {
        when {
            v.view == "guide" && v.session != null -> stop()
            v.view == "routes" && v.plan != null -> back()
            else -> @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        /** A start from the device's position is refused after this long. */
        const val STALE_START = 5 * 60_000L
        /** After this long in the background, the next return starts a new visit. */
        const val IDLE_VISIT = 30 * 60_000L
    }
}
