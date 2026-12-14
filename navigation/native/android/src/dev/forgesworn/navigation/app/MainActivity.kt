package dev.forgesworn.navigation.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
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
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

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
        if (v.leftAt > 0 && System.currentTimeMillis() - v.leftAt > Config.IDLE_VISIT_MS) v.expire()
        v.leftAt = 0
        if (v.following && !v.locator.watching) v.watch()
        render()
    }

    override fun onStop() {
        // The time away counts towards a new visit. Guidance under its
        // notification carries on; without one it pauses, and a pending
        // "Use my location" ends.
        if (!isChangingConfigurations) {
            v.leftAt = System.currentTimeMillis()
            if (v.following && !v.background) {
                v.stopLocation()
                v.guide.status = "Paused while the app was out of sight. Allow notifications for Navigate to keep guiding with the screen locked."
            } else if (!v.following && v.locator.watching) {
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
            "Guidance positions stay on this device. Postcodes and routes are requested from ${Service.host} only after you agree: " +
                "a route request carries its start and destination, which may be your location, and every request reveals your IP address. " +
                "No account, advertising, analytics or tracking.",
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
        voiceButton.update(when (v.voiceState) {
            "on" -> "Voice on"
            "checking" -> "Checking voices…"
            "none" -> "No offline voice"
            else -> "Voice off"
        })
        // The screen stays on only while following; the window is told only on a change.
        val awake = v.view == "guide" && v.following
        if (awake != keptAwake) {
            keptAwake = awake
            if (awake) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private var keptAwake = false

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
        "follow" -> "Follow with your location" to "Your position guides you turn by turn.\n\n" +
            "On this device: your position is used here and is not sent while you follow the route.\n\n" +
            "Positioning: satellites only, with no Wi-Fi or mobile network lookup.\n\n" +
            "In the background: guidance continues if you switch apps or lock the screen. A notification shows the next turn and a Stop button. " +
            "With notifications off, guidance pauses while the app is out of sight.\n\n" +
            "Stops: when you arrive or press Stop, or close the app from recent apps."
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

    /**
     * Ask Android for precise location only when it is first needed, and for
     * the guidance notification once, when guidance first starts.
     */
    private fun withLocation(kind: String) {
        val wanted = mutableListOf<String>()
        if (!v.locator.permitted()) wanted += listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (kind == "follow" && Build.VERSION.SDK_INT >= 33 && !v.askedNotifications &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            v.askedNotifications = true
            wanted += Manifest.permission.POST_NOTIFICATIONS
        }
        if (wanted.isEmpty()) return proceed(kind, v.locator.permitted())
        v.waitingFor = kind
        requestPermissions(wanted.toTypedArray(), 1)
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
    /** The chosen points, if both are set and the start is not an old position. */
    private fun points(): Pair<Place, Place>? {
        val to = v.to ?: return run { v.planStatus = "Choose a destination from the matches first."; render(); null }
        val from = v.from ?: return run { v.planStatus = "Choose a start, or use your location."; render(); null }
        if (from.at > 0 && System.currentTimeMillis() - from.at > Config.STALE_START_MS) {
            v.from = null
            v.fromText = ""
            v.planStatus = "Your location from ${clock(from.at)} is out of date. Use your location again, or search for a start."
            render()
            return null
        }
        return from to to
    }

    private fun findRoutes() {
        points() ?: return
        ask("route") {
            // The points may have changed, or aged, while the question was open.
            val (from, to) = points() ?: return@ask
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
    }
}
