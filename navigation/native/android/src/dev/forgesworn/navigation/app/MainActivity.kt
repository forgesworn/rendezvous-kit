package dev.forgesworn.navigation.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.content.Intent
import android.content.Context
import android.net.Uri
import android.text.Editable
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import dev.forgesworn.navigation.NavCore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Android host for the navigation core: it draws what [Visit] holds and
 * passes the person's choices to it. It makes no routing or guidance
 * decisions, and holds no request or location of its own.
 */
class MainActivity : Activity() {
    private val v = Visit

    // Plan
    /** One stop's row: its field, matches, inline error and controls. */
    private class StopView(val row: LinearLayout, val field: EditText, val error: TextView, val results: LinearLayout, val up: ImageButton, val down: ImageButton, val remove: Button, val stay: Button)
    private val stopViews = HashMap<String, StopView>()
    /** The street maps built for the screens now showing, which MapLibre needs the activity's lifecycle for. */
    private val holders = ArrayList<MapHolder>()
    private var corridorRun = 0
    private var shownStops: List<String>? = null
    private lateinit var stopsHead: TextView
    private lateinit var stopRows: LinearLayout
    private lateinit var addStopButton: Button
    private lateinit var stopsFull: TextView
    private lateinit var reverseButton: Button
    private lateinit var cancelButton: Button
    private lateinit var toField: EditText
    private lateinit var fromField: EditText
    private lateinit var toResults: LinearLayout
    private lateinit var fromResults: LinearLayout
    private lateinit var toError: TextView
    private lateinit var fromError: TextView
    private lateinit var driveOptions: View
    private lateinit var find: Button
    private lateinit var status: TextView
    private lateinit var planMap: RouteMapView
    private var planMapKey: Any? = null
    private lateinit var planA: LinearLayout
    private lateinit var planB: LinearLayout
    /** The saved route's card, or the note that it could not be read. */
    private lateinit var savedBox: LinearLayout
    private var shownSaved: Any? = null

    // Routes
    private lateinit var routesTo: TextView
    private lateinit var routesFrom: TextView
    private lateinit var routeList: LinearLayout
    private lateinit var stepList: LinearLayout
    private lateinit var routesStatus: TextView
    private lateinit var routesMap: MapHolder
    private lateinit var saveButton: Button
    private lateinit var walksBox: LinearLayout
    private lateinit var walksNote: TextView
    private lateinit var firstWalkButton: Button
    private lateinit var walkButton: Button
    private lateinit var trafficBox: LinearLayout
    private lateinit var trafficHead: TextView
    private lateinit var trafficButton: Button
    private lateinit var trafficNote: TextView
    private lateinit var alertList: LinearLayout
    /** Routes, trip mode: the totals and one row for each leg. */
    private lateinit var tripScreen: LinearLayout
    private lateinit var tripTime: TextView
    private lateinit var tripKm: TextView
    private lateinit var tripStays: TextView
    private lateinit var tripFerry: TextView
    private lateinit var legList: LinearLayout
    private lateinit var legLine: TextView
    private lateinit var directionsHead: TextView
    private lateinit var startButton: Button
    private var startSecondary = false
    private var shownTrip: List<Any?>? = null
    /** The leg row to give focus back to when its view closes. */
    private var returnTo: Int? = null

    // Guidance
    private lateinit var panel: LinearLayout
    private lateinit var turn: TurnView
    private lateinit var turnDistance: TextView
    private lateinit var turnText: TextView
    private lateinit var thenRow: LinearLayout
    private lateinit var thenGlyph: TurnView
    private lateinit var then: TextView
    private lateinit var lanesBox: LinearLayout
    private lateinit var lanesRule: View
    private lateinit var lanesWhen: TextView
    private lateinit var lanesChoice: TextView
    private lateinit var lanesRow: LaneRowView
    private lateinit var caution: View
    private lateinit var eta: TextView
    private lateinit var remaining: TextView
    private lateinit var arrival: TextView
    private lateinit var guideStatus: TextView
    private lateinit var voiceSwitch: Switch
    private lateinit var stopButton: Button
    private lateinit var rerouteButton: Button
    /** At the end of a stage with another to follow: opens it. */
    private lateinit var nextButton: Button
    private lateinit var guideMap: MapHolder
    private lateinit var tripBox: View
    private lateinit var finishLine: TextView

    private lateinit var planView: View
    private lateinit var routesView: View
    private lateinit var guideView: View
    private lateinit var privacyView: View
    private var quiet = false
    private var dialog: AlertDialog? = null
    /** The plan and selection the routes screen last drew, to redraw only on change. */
    /** What the cards were last drawn from: the plan, the chosen route, the reports and the walks. */
    private var drawn: List<Any?>? = null
    private var insets = intArrayOf(0, 0, 0, 0)
    private var root: FrameLayout? = null
    private var shownScreen = ""
    private var imeBottom = 0

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // The service is read before anything can ask for it. A check build can start with none seeded.
        Service.init(this, seed = !(Config.LOOPBACK && intent.getBooleanExtra("noseed", false)))
        v.attach(this)
        v.screen = this
        v.newRoute = ::fetchCorridor
        buildAll()
        // Matches are not kept; look again for a field still being typed.
        if (v.to == null && v.toText.trim().length >= 2) search("to")
        if (v.from == null && v.fromText.trim().length >= 2) search("from")
        for (stop in v.stops) if (stop.place == null && stop.text.trim().length >= 2) search(stop.key)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT) { if (!handleBack()) finish() }
        }
        if (Config.GALLERY) intent.getStringExtra("gallery")?.let { Gallery.apply(this, it) }
        handleLink(intent)
    }

    /** Build every screen for the current size, insets and font; the visit's state is drawn into them afterwards. */
    private fun buildAll() {
        for (old in holders) old.destroy()
        holders.clear()
        val frame = FrameLayout(this).apply { setBackgroundColor(col("canvas")) }
        root = frame
        planView = buildPlan()
        routesView = buildRoutes()
        guideView = buildGuide()
        privacyView = buildPrivacy()
        serviceView = buildService()
        for (screen in listOf(planView, routesView, guideView, privacyView, serviceView)) frame.addView(screen, FrameLayout.LayoutParams(MATCH, MATCH))
        frame.setOnApplyWindowInsetsListener { _, given ->
            val next: IntArray
            val keyboard: Int
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = given.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                next = intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
                keyboard = given.getInsets(WindowInsets.Type.ime()).bottom
            } else {
                @Suppress("DEPRECATION")
                next = intArrayOf(given.systemWindowInsetLeft, given.systemWindowInsetTop, given.systemWindowInsetRight, given.systemWindowInsetBottom)
                keyboard = 0
            }
            imeBottom = keyboard
            // The keyboard moves often and only lifts the plan; the bars rebuild the screens once.
            if (!next.contentEquals(insets)) {
                insets = next
                rebuild()
            } else applyBottom()
            given
        }
        setContentView(frame)
        v.announcer = Announcer { frame.announceForAccessibility(it) }
        v.buzz = ::buzz
        render()
    }

    private fun rebuild() {
        buildAll()
        if (v.to == null && v.toText.trim().length >= 2) search("to")
        if (v.from == null && v.fromText.trim().length >= 2) search("from")
        for (stop in v.stops) if (stop.place == null && stop.text.trim().length >= 2) search(stop.key)
    }

    /** The keyboard lifts the plan's bottom edge; the other screens ignore it. */
    private fun applyBottom() {
        planView.setPadding(0, 0, 0, maxOf(0, imeBottom - insets[3]))
    }

    override fun onConfigurationChanged(config: Configuration) {
        super.onConfigurationChanged(config)
        rebuild()
        turnPicker()
    }

    override fun onStart() {
        super.onStart()
        holders.forEach { it.onStart() }
        v.back()
        render()
    }

    override fun onResume() {
        super.onResume()
        holders.forEach { it.onResume() }
    }

    override fun onPause() {
        holders.forEach { it.onPause() }
        super.onPause()
    }

    override fun onLowMemory() {
        super.onLowMemory()
        holders.forEach { it.onLowMemory() }
    }

    override fun onStop() {
        holders.forEach { it.onStop() }
        if (!isChangingConfigurations) v.away()
        super.onStop()
    }

    override fun onDestroy() {
        for (old in holders) old.destroy()
        holders.clear()
        v.newRoute = null
        dialog?.dismiss()
        dialog = null
        picker?.dismiss()
        picker = null
        if (v.screen === this) v.screen = null
        v.announcer = null
        v.buzz = null
        if (isFinishing && !isChangingConfigurations) {
            // Leaving the app ends guidance and releases the voice.
            v.stopGuidance()
            if (v.view == "guide") v.view = if (v.hasRoutes) "routes" else "plan"
            v.voice?.close()
            v.voice = null
            v.voiceState = "off"
        }
        super.onDestroy()
    }

    // ---------- Size classes ----------
    private val widthDp get() = resources.configuration.screenWidthDp
    private val heightDp get() = resources.configuration.screenHeightDp
    private val landscape get() = widthDp > heightDp
    private val shortHeight get() = heightDp < 480
    private val fontScale get() = resources.configuration.fontScale
    private val bigText get() = fontScale >= 1.5f
    /** Two panes: the list on one side and the map on the other. */
    private val twoPane get() = widthDp >= 840 || landscape
    private val margin get() = if (widthDp >= 600) 24 else 16

    // ---------- Building blocks ----------
    private fun dp(n: Int) = (n * resources.displayMetrics.density).roundToInt()
    private fun col(name: String) = Pal.of(this, name)

    private fun label(text: CharSequence = "", size: Float = 16f, bold: Boolean = false, colour: String = "ink") = TextView(this).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(col(colour))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun heading(text: String) = label(text, 28f, bold = true).apply { isAccessibilityHeading = true }

    private fun section(text: String) = label(text, 16f, bold = true).apply {
        isAccessibilityHeading = true
        setPadding(0, dp(24), 0, dp(8))
    }

    private fun styled(b: Button, fill: String?, edge: String?, text: String, high: Int) = b.apply {
        isAllCaps = false
        stateListAnimator = null
        minHeight = dp(high)
        minimumHeight = dp(high)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setTypeface(typeface, Typeface.BOLD)
        setTextColor(col(text))
        background = withFocus(this@MainActivity, shape(this@MainActivity, fill, edge))
        setPadding(dp(20), dp(8), dp(20), dp(8))
    }

    private fun primary(text: String, onClick: () -> Unit) = styled(Button(this).also { it.text = text }, "accent", null, "on_accent", 56).apply { setOnClickListener { onClick() } }
    private fun secondary(text: String, onClick: () -> Unit) = styled(Button(this).also { it.text = text }, "surface", "outline", "accent", 48).apply { setOnClickListener { onClick() } }
    private fun plain(text: String, colour: String = "accent", onClick: () -> Unit) = styled(Button(this).also { it.text = text }, null, null, colour, 48).apply {
        setOnClickListener { onClick() }
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
    }

    /** A text button whose text sits on the field's edge, not 20 dp inside it. */
    private fun flush(b: Button) = b.apply { setPadding(0, dp(8), dp(20), dp(8)) }

    private fun column(pad: Int = margin) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(pad), dp(16), dp(pad), dp(24))
    }

    /** A screen's scrolling content, centred and no wider than [maxDp] on big screens. */
    private fun scroll(content: View, maxDp: Int = 640) = ScrollView(this).apply {
        isFillViewport = true
        val holder = FrameLayout(context)
        val widest = dp(maxDp)
        holder.addView(content, FrameLayout.LayoutParams(if (resources.displayMetrics.widthPixels > widest) widest else MATCH, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL))
        addView(holder)
    }

    private fun live(view: TextView) = view.apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }

    /** Set text only when it changes, so a live region is not announced again. */
    private fun TextView.update(value: CharSequence) {
        if (text.toString() != value.toString()) text = value
    }

    private fun pad(view: View, l: Int = 0, t: Int = 0, r: Int = 0, b: Int = 0) = view.also { it.setPadding(dp(l), dp(t), dp(r), dp(b)) }

    /** A pill label: reason chips are filled, flag chips outlined. On the chosen card, whose own fill is the same, a reason chip is filled with the canvas. */
    private fun chip(text: String, filled: Boolean, triangle: String? = null, onChosen: Boolean = false) = TextView(this).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setTextColor(col("ink"))
        background = if (filled) shape(this@MainActivity, if (onChosen) "canvas" else "accent_container") else shape(this@MainActivity, null, "outline")
        setPadding(dp(12), dp(4), dp(12), dp(4))
    }

    private fun field(hint: String, which: String) = EditText(this).apply {
        this.hint = hint
        setHintTextColor(col("muted"))
        setTextColor(col("ink"))
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_POSTAL_ADDRESS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        imeOptions = EditorInfo.IME_ACTION_NEXT or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        minHeight = dp(52)
        isSaveEnabled = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        decorate(this, false)
        setOnFocusChangeListener { _, _ -> decorate(this, v.errorOf(which).isNotEmpty()) }
        setOnEditorActionListener { _, _, _ ->
            // Return in the destination moves to the start; in the start it runs Find routes; in a stop it moves on to the next.
            when (which) {
                "to" -> fromField.requestFocus()
                "from" -> findRoutes()
                else -> {
                    val at = v.stops.indexOfFirst { it.key == which }
                    val next = v.stops.getOrNull(at + 1)?.let { stopViews[it.key]?.field }
                    if (next != null) next.requestFocus() else findRoutes()
                }
            }
            true
        }
        val pending = Runnable { search(which) }
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (quiet) return
                v.typed(which, s.toString())
                decorate(this@apply, false)
                v.main.removeCallbacks(pending)
                v.main.postDelayed(pending, 120)
            }
        })
    }

    /** A field's edge: 1 dp outline, 2 dp accent in focus, 2 dp danger in error. */
    private fun decorate(field: EditText, error: Boolean) {
        val name = if (error) "danger" else if (field.hasFocus()) "accent" else "outline"
        field.background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(col("surface"))
            setStroke(dp(if (error || field.hasFocus()) 2 else 1), col(name))
        }
    }

    private fun matchRow(name: String, hint: String, accent: Boolean = false, onClick: () -> Unit) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        isClickable = true
        isFocusable = true
        minimumHeight = dp(56)
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(4), dp(8), dp(4), dp(8))
        background = withFocus(this@MainActivity, shape(this@MainActivity, null, radiusDp = 8))
        addView(label(name, bold = true, colour = if (accent) "accent" else "ink").also { it.setPadding(0, 0, 0, 0) })
        if (hint.isNotEmpty()) addView(label(hint, 14f, colour = "muted").also { it.setPadding(0, 0, 0, 0) })
        contentDescription = if (hint.isEmpty()) name else "$name, $hint"
        setOnClickListener { onClick() }
    }

    // ---------- Stops on the way ----------
    private fun iconButton(up: Boolean, name: String, onClick: () -> Unit) = ImageButton(this).apply {
        contentDescription = name
        background = withFocus(this@MainActivity, shape(this@MainActivity, null, radiusDp = 12), 12)
        minimumWidth = dp(48)
        minimumHeight = dp(48)
        setPadding(dp(12), dp(12), dp(12), dp(12))
        tag = up
        setOnClickListener { onClick() }
    }

    private fun paintArrow(b: ImageButton) {
        b.setImageDrawable(ArrowDrawable(b.tag as Boolean, col(if (b.isEnabled) "accent" else "outline"), dp(24)))
    }

    /** One stop's row: badge in a 40-wide gutter, then field, matches, Choose on the map and the controls on the field's edge. */
    private fun buildStop(stop: Stop, number: Int): StopView {
        val which = stop.key
        val badge = BadgeView(this, number)
        val field = field("Place, street or postcode", which)
        val error = label("", 14f, colour = "danger")
        val results = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val up = iconButton(true, "Move stop earlier") { moveStopRow(which, -1) }
        val down = iconButton(false, "Move stop later") { moveStopRow(which, 1) }
        val remove = plain("Remove") { removeStop(which) }.apply { setPadding(dp(8), dp(8), dp(12), dp(8)) }
        val stay = styled(Button(this).also { it.text = "" }, "surface", "outline", "accent", 48).apply {
            setPadding(dp(14), dp(4), dp(14), dp(4))
            setOnClickListener { chooseStay(which) }
        }
        val stayName = label("Stay", 16f, colour = "ink").apply { setPadding(0, 0, dp(8), 0); gravity = Gravity.CENTER_VERTICAL }
        val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
        // At large text, on a narrow screen or in a form pane, the controls split: the stay control, then the arrows and Remove.
        // A two-pane Plan keeps its form in a 420 dp pane, which the one-row controls overflow.
        val split = bigText || widthDp < 380 || twoPane
        val stayRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(stayName, LinearLayout.LayoutParams(wrap, dp(48)))
            addView(stay, LinearLayout.LayoutParams(if (split) 0 else wrap, dp(48), if (split) 1f else 0f))
        }
        val moveRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(up, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(down, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(remove, LinearLayout.LayoutParams(wrap, dp(48)))
        }
        val controls = LinearLayout(this).apply {
            if (split) {
                orientation = LinearLayout.VERTICAL
                addView(stayRow, LinearLayout.LayoutParams(MATCH, wrap))
                addView(moveRow, LinearLayout.LayoutParams(wrap, wrap))
            } else {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(stayRow)
                addView(View(context), LinearLayout.LayoutParams(0, 1, 1f))
                addView(moveRow)
            }
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(field)
            addView(error)
            addView(results)
            addView(flush(plain("Choose on the map") { pickOnMap(which) }), LinearLayout.LayoutParams(wrap, wrap))
            addView(controls, LinearLayout.LayoutParams(MATCH, wrap))
        }
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            addView(badge, LinearLayout.LayoutParams(dp(40), dp(52)).apply { gravity = Gravity.TOP })
            addView(column, LinearLayout.LayoutParams(0, wrap, 1f))
        }
        return StopView(row, field, error, results, up, down, remove, stay)
    }

    /** Draw the stops: rows are made again only when the stops themselves change. */
    /** The expanded Plan's map: the start ring, numbered stop markers and the destination dot, as they are chosen. */
    private fun renderPlanMap() {
        val from = v.from
        val to = v.to
        val marks = v.stops.withIndex().mapNotNull { (i, s) -> s.place?.let { StopMark(it.lat, it.lon, i + 1) } }
        val key = listOf(from?.lat, from?.lon, to?.lat, to?.lon, marks.map { Triple(it.lat, it.lon, it.number) })
        if (key == planMapKey) return
        planMapKey = key
        planMap.data = MapData(
            land = true,
            start = from?.let { doubleArrayOf(it.lat, it.lon) },
            end = to?.let { doubleArrayOf(it.lat, it.lon) },
            stops = marks,
        )
    }

    private fun renderStops() {
        val keys = v.stops.map { it.key }
        if (keys != shownStops) {
            shownStops = keys
            stopRows.removeAllViews()
            stopViews.clear()
            for ((i, stop) in v.stops.withIndex()) {
                val view = buildStop(stop, i + 1)
                stopViews[stop.key] = view
                stopRows.addView(view.row, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(16) })
            }
        }
        val n = v.stops.size
        stopsHead.visibility = if (n > 0) View.VISIBLE else View.GONE
        v.stops.forEachIndexed { i, stop ->
            val view = stopViews[stop.key] ?: return@forEachIndexed
            val number = i + 1
            view.field.contentDescription = "Stop $number"
            setQuietly(view.field, stop.text)
            if (stop.place != null) view.results.removeAllViews()
            showError(view.field, view.error, stop.error)
            view.stay.update(stayLabel(stop.stay) + " \u25BE")
            view.stay.contentDescription = "Stay at stop $number, ${stayLabel(stop.stay)}"
            view.up.contentDescription = "Move stop $number earlier"
            view.down.contentDescription = "Move stop $number later"
            view.remove.contentDescription = "Remove stop $number"
            // Disabled at the ends, not hidden, so the row never shifts; both go with one stop.
            view.up.visibility = if (n > 1) View.VISIBLE else View.GONE
            view.down.visibility = if (n > 1) View.VISIBLE else View.GONE
            view.up.isEnabled = i > 0
            view.down.isEnabled = i < n - 1
            paintArrow(view.up)
            paintArrow(view.down)
        }
        addStopButton.visibility = if (n < MAX_STOPS) View.VISIBLE else View.GONE
        stopsFull.visibility = if (n >= MAX_STOPS) View.VISIBLE else View.GONE
        reverseButton.visibility = if (canReverse(v.from != null, v.to != null, (v.from?.at ?: 0) > 0)) View.VISIBLE else View.GONE
    }

    private fun announce(text: String) {
        root?.announceForAccessibility(text)
    }

    private fun addStop() {
        val stop = v.addStop() ?: return
        render()
        stopViews[stop.key]?.field?.let { f ->
            f.requestFocus()
            f.post { getSystemService(android.view.inputmethod.InputMethodManager::class.java).showSoftInput(f, 0) }
        }
    }

    private fun removeStop(which: String) {
        val i = v.stops.indexOfFirst { it.key == which }
        if (i < 0) return
        v.stops.removeAt(i)
        render()
        announce("Stop ${i + 1} removed.")
        // Focus goes to the next stop's field, else the previous one's, else Add a stop.
        (v.stops.getOrNull(i) ?: v.stops.getOrNull(i - 1))?.let { stopViews[it.key]?.field?.requestFocus() } ?: addStopButton.requestFocus()
    }

    private fun moveStopRow(which: String, by: Int) {
        val i = v.stops.indexOfFirst { it.key == which }
        if (i < 0) return
        val moved = moveStop(v.stops.toList(), i, by)
        if (moved == v.stops.toList()) return
        v.stops.clear()
        v.stops.addAll(moved)
        buzz(Buzz.SELECT)
        render()
        announce("Stop moved. It is now stop ${i + by + 1}.")
        // Focus stays on the same arrow in the moved row's new place, or on the other when that end is now disabled.
        val view = stopViews[which] ?: return
        val same = if (by < 0) view.up else view.down
        (if (same.isEnabled) same else if (by < 0) view.down else view.up).requestFocus()
    }

    private fun reverse() {
        if (!canReverse(v.from != null, v.to != null, (v.from?.at ?: 0) > 0)) return
        val (start, end, via) = reverseTrip(v.from, v.to, v.stops.toList())
        v.from = start
        v.to = end
        v.fromText = start?.name ?: ""
        v.toText = end?.name ?: ""
        v.stops.clear()
        v.stops.addAll(via)
        render()
        announce("Trip reversed.")
    }

    /** The stay control opens a single-choice dialog, never on top of another. */
    private fun chooseStay(which: String) {
        val stop = v.stop(which) ?: return
        val i = v.stops.indexOf(stop) + 1
        dialog?.dismiss()
        dialog = AlertDialog.Builder(this)
            .setTitle("Stay at stop $i")
            .setSingleChoiceItems(STAY_OPTIONS.map { stayLabel(it) }.toTypedArray(), STAY_OPTIONS.indexOf(stop.stay).coerceAtLeast(0)) { d, at ->
                stop.stay = STAY_OPTIONS[at]
                buzz(Buzz.SELECT)
                d.dismiss()
                render()
            }
            .show()
    }

    // ---------- Plan ----------
    private fun buildPlan(): View {
        val a = column()
        val b = column()
        planA = a
        planB = b
        savedBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        shownSaved = null
        val heading = heading("Where to?")
        a.addView(heading)
        buildServiceCard()
        shownCard = null
        shownService = null
        a.addView(svcTop)
        toField = field("Place, street or postcode", "to").also { it.contentDescription = "Destination" }
        a.addView(toField, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) })
        toError = label("", 14f, colour = "danger")
        a.addView(toError)
        toResults = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        a.addView(toResults)
        a.addView(flush(plain("Choose on the map") { pickOnMap("to") }), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val fromLabel = label("From", bold = true).apply { setPadding(0, dp(20), 0, dp(4)) }
        a.addView(fromLabel)
        fromField = field("Place, street or postcode", "from")
        fromLabel.labelFor = View.generateViewId().also { fromField.id = it }
        a.addView(fromField)
        fromError = label("", 14f, colour = "danger")
        a.addView(fromError)
        fromResults = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        a.addView(fromResults)
        a.addView(secondary("Use my location") { useLocation() }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) })
        a.addView(flush(plain("Choose on the map") { pickOnMap("from") }), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
        // Stops on the way, in travel order under From; the label and rows appear with the first stop.
        stopViews.clear()
        shownStops = null
        stopsHead = section("Stops on the way").apply { visibility = View.GONE }
        stopRows = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        a.addView(stopsHead)
        a.addView(stopRows)
        addStopButton = flush(plain("Add a stop") { addStop() })
        stopsFull = label("Up to four stops.", 14f, colour = "muted").apply { visibility = View.GONE; setPadding(0, dp(12), dp(16), dp(12)) }
        reverseButton = flush(plain("Reverse trip") { reverse() })
        a.addView(LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(addStopButton)
            addView(stopsFull)
            addView(reverseButton, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(16) })
        }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(16) })

        val modes = RadioGroup(this).apply {
            orientation = RadioGroup.HORIZONTAL
            id = View.generateViewId()
        }
        b.addView(label("Travel by", bold = true).apply { isAccessibilityHeading = true; labelFor = modes.id })
        for ((value, text) in listOf("drive" to "Car", "cycle" to "Bike", "walk" to "On foot")) {
            modes.addView(RadioButton(this).apply {
                id = View.generateViewId()
                this.text = text
                buttonDrawable = null
                gravity = Gravity.CENTER
                minHeight = dp(48)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(col("ink"))
                isChecked = v.mode == value
                setPadding(dp(8), dp(8), dp(8), dp(8))
                fun paint() {
                    background = if (isChecked) shape(this@MainActivity, "accent_container", "accent", 2) else shape(this@MainActivity, null, "outline")
                    this.text = if (isChecked) "✓ $text" else text
                }
                paint()
                setOnCheckedChangeListener { _, on ->
                    if (on) {
                        v.mode = value
                        driveOptions.visibility = if (value == "drive") View.VISIBLE else View.GONE
                    }
                    paint()
                }
            }, RadioGroup.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        }
        b.addView(modes)
        val avoid = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        avoid.addView(label("Avoid", bold = true).apply { isAccessibilityHeading = true; setPadding(0, dp(20), 0, dp(8)) })
        val chips = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for ((value, text) in listOf("tolls" to "Tolls", "motorways" to "Motorways", "ferries" to "Ferries")) {
            chips.addView(CheckBox(this).apply {
                this.text = text
                buttonDrawable = null
                gravity = Gravity.CENTER
                minHeight = dp(48)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setTextColor(col("ink"))
                isChecked = value in v.avoid
                contentDescription = "Avoid $text"
                setPadding(dp(14), dp(4), dp(14), dp(4))
                fun paint() {
                    background = if (isChecked) shape(this@MainActivity, "accent_container", "accent", 2) else shape(this@MainActivity, null, "outline")
                    this.text = if (isChecked) "✓ $text" else text
                }
                paint()
                setOnCheckedChangeListener { _, on ->
                    if (on) v.avoid.add(value) else v.avoid.remove(value)
                    paint()
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8) })
        }
        avoid.addView(HorizontalChips(this).also { it.addView(chips) })
        driveOptions = avoid
        b.addView(avoid)
        find = primary("Find routes") { findRoutes() }
        b.addView(find, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(20) })
        // While a trip is found Cancel takes Find routes' place, at its size.
        cancelButton = styled(Button(this).also { it.text = "Cancel" }, "surface", "outline", "accent", 56).apply { visibility = View.GONE; setOnClickListener { v.cancelFinding(); render() } }
        b.addView(cancelButton, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(20) })
        status = live(label("", 16f, colour = "muted"))
        b.addView(status)
        b.addView(savedBox)
        b.addView(svcFooter)
        privacyLine = label("", 14f, colour = "muted").also { it.tag = "privacy"; it.setPadding(0, dp(24), 0, dp(8)) }
        b.addView(privacyLine)
        b.addView(flush(plain("Your service") { openService() }))
        b.addView(flush(plain("Privacy and data") { openPrivacy() }))

        planMap = RouteMapView(this).apply { data = MapData(land = true) }
        planMapKey = null
        return when {
            landscape && shortHeight -> LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(insets[0], insets[1], insets[2], insets[3])
                addView(ScrollView(context).apply { addView(a) }, LinearLayout.LayoutParams(0, MATCH, 1f))
                addView(ScrollView(context).apply { addView(b) }, LinearLayout.LayoutParams(0, MATCH, 1f))
            }
            widthDp >= 840 -> LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(insets[0], 0, insets[2], insets[3])
                val both = column().apply { addView(a); addView(b) }
                addView(ScrollView(context).apply { addView(both); setPadding(0, insets[1], 0, insets[3]); clipToPadding = false }, LinearLayout.LayoutParams(dp(420), MATCH))
                addView(planMap, LinearLayout.LayoutParams(0, MATCH, 1f))
            }
            else -> {
                val both = column().apply { addView(a); addView(b) }
                scroll(both, 560).apply { setPadding(insets[0], insets[1], insets[2], insets[3]); clipToPadding = false }
            }
        }
    }

    /** A row of chips that scrolls sideways rather than wrapping off screen at large text. */
    private class HorizontalChips(context: android.content.Context) : android.widget.HorizontalScrollView(context) {
        init { isHorizontalScrollBarEnabled = false }
    }

    // ---------- Routes ----------
    private fun buildRoutes(): View {
        routesTo = heading("")
        routesFrom = label("", 14f, colour = "muted")
        routesStatus = live(label("", 14f, colour = "muted"))
        routeList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        stepList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        // Walks across the gaps between the road and the pins: optional, each asked about every time.
        walksNote = live(label("", 14f, colour = "muted"))
        firstWalkButton = plain("Check the first walk") { checkWalk(NavCore.Stage.FIRST_WALK) }
        walkButton = plain("Check the final walk") { checkWalk(NavCore.Stage.WALK) }
        walksBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            addView(section("Walking"))
            addView(walksNote)
            addView(firstWalkButton)
            addView(walkButton)
        }
        // Traffic reports, for a car only: optional, asked about once a visit, and never changing a route.
        trafficHead = section("Traffic")
        trafficButton = plain("Check traffic reports") { checkTraffic() }
        trafficNote = live(label(TRAFFIC_NOTE, 14f, colour = "muted"))
        alertList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        trafficBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(trafficHead)
            addView(trafficButton)
            addView(trafficNote)
            addView(alertList)
        }
        // Trip mode: totals, then one row for each leg. Each leg opens its own view of the routes screen.
        tripTime = label("", 24f, bold = true)
        tripKm = label("", 16f, colour = "muted")
        tripStays = label("", 14f, colour = "muted")
        tripFerry = label("", 14f, colour = "muted")
        legList = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        tripScreen = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            addView(LinearLayout(context).apply {
                orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
                addView(tripTime, LinearLayout.LayoutParams(if (bigText) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, if (bigText) 0f else 1f))
                addView(tripKm)
                // One node: "Trip, 40 min, 7.0 km, includes 20 min of stays".
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            })
            addView(tripStays)
            addView(tripFerry)
            addView(legList)
        }
        legLine = label("", 14f, colour = "muted").apply { visibility = View.GONE }
        directionsHead = section("Directions")
        val content = column().apply {
            addView(routesTo)
            addView(routesFrom)
            addView(legLine)
            addView(routesStatus)
            addView(tripScreen)
            addView(routeList)
            addView(walksBox)
            addView(trafficBox)
            addView(directionsHead)
            addView(stepList)
            addView(label("Routes © OpenStreetMap contributors", 12f, colour = "muted").apply { setPadding(0, dp(12), 0, dp(12)) })
        }
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(col("canvas"))
            // Clear of the navigation bar in every shape: in two panes it sits under the list column.
            setPadding(dp(margin), dp(8), dp(margin), dp(8) + insets[3])
            addView(View(context).apply { setBackgroundColor(col("line")) }, LinearLayout.LayoutParams(MATCH, dp(1)).apply { bottomMargin = dp(8); setMargins(-dp(margin), 0, -dp(margin), dp(8)) })
            // Save for offline beside Start; side by side, or stacked at large text.
            saveButton = secondary("Save for offline") { save() }
            val start = primary("Start") { start() }
            startButton = start
            startSecondary = false
            addView(LinearLayout(context).apply {
                orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
                // Aligned by box, not by text baseline, so a button never drops below the bar.
                isBaselineAligned = false
                if (bigText) {
                    addView(saveButton, LinearLayout.LayoutParams(MATCH, dp(56)).apply { bottomMargin = dp(8) })
                    addView(start, LinearLayout.LayoutParams(MATCH, dp(56)))
                } else {
                    // Save takes the width of its label on one line; Start takes the rest.
                    saveButton.maxLines = 1
                    addView(saveButton, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(56)).apply { marginEnd = dp(12) })
                    addView(start, LinearLayout.LayoutParams(0, dp(56), 1f))
                }
            })
        }
        routesMap = MapHolder(this, guidance = false).also { holders.add(it) }
        routesMap.source = { if (Street.on(this) && !v.following) (if (Config.GALLERY && Street.hasCorridor(this)) Street.corridorTiles(this) else Street.liveTiles()) else null }
        val back = ImageButton(this).apply {
            val array = theme.obtainStyledAttributes(intArrayOf(android.R.attr.homeAsUpIndicator))
            setImageDrawable(array.getDrawable(0)?.mutate()?.also { it.setTint(col("ink")) })
            array.recycle()
            contentDescription = "Back"
            background = shape(this@MainActivity, "surface", "outline")
            minimumWidth = dp(48)
            minimumHeight = dp(48)
            setOnClickListener { back() }
        }
        return if (twoPane) {
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(insets[0], insets[1], 0, 0)
                // On a short screen the back control floats over the map, so the list gets the height.
                val floating = shortHeight
                val left = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    if (!floating) addView(LinearLayout(context).apply {
                        setPadding(dp(8), dp(4), dp(8), 0)
                        addView(back, LinearLayout.LayoutParams(dp(48), dp(48)))
                    })
                    addView(ScrollView(context).apply { addView(content) }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                    addView(bar)
                }
                addView(left, LinearLayout.LayoutParams(if (widthDp >= 840) dp(420) else min(dp(420), (resources.displayMetrics.widthPixels * 0.5f).toInt()), MATCH))
                addView(FrameLayout(context).apply {
                    addView(routesMap, FrameLayout.LayoutParams(MATCH, MATCH))
                    if (floating) addView(back, FrameLayout.LayoutParams(dp(48), dp(48)).apply { setMargins(dp(8), dp(8) + insets[1], 0, 0) })
                }, LinearLayout.LayoutParams(0, MATCH, 1f))
            }
        } else {
            val band = (heightDp * if (widthDp >= 600) 0.35f else 0.30f).toInt().coerceIn(if (widthDp >= 600) 200 else 160, if (widthDp >= 600) 400 else 320)
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(insets[0], 0, insets[2], 0)
                addView(FrameLayout(context).apply {
                    addView(routesMap, FrameLayout.LayoutParams(MATCH, MATCH))
                    addView(back, FrameLayout.LayoutParams(dp(48), dp(48)).apply { setMargins(dp(8), dp(8) + insets[1], 0, 0) })
                }, LinearLayout.LayoutParams(MATCH, dp(band) + insets[1]))
                addView(ScrollView(context).apply {
                    val holder = FrameLayout(context)
                    holder.addView(content, FrameLayout.LayoutParams(if (resources.displayMetrics.widthPixels > dp(640)) dp(640) else MATCH, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL))
                    addView(holder)
                }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(bar)
            }
        }
    }

    private fun mark(): RadioButton = RadioButton(this).apply {
        isFocusable = false
        isClickable = false
        buttonTintList = ColorStateList.valueOf(col("accent"))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** Which of the routes screen's shapes is showing: single, trip, leg, saved, savedtrip or savedleg. */
    private fun setMode(mode: String) {
        val trip = mode == "trip" || mode == "savedtrip"
        val leg = mode == "leg" || mode == "savedleg"
        tripScreen.visibility = if (trip) View.VISIBLE else View.GONE
        routeList.visibility = if (trip) View.GONE else View.VISIBLE
        if (trip) walksBox.visibility = View.GONE
        directionsHead.visibility = if (trip) View.GONE else View.VISIBLE
        stepList.visibility = if (trip) View.GONE else View.VISIBLE
        legLine.visibility = if (leg) View.VISIBLE else View.GONE
        saveButton.visibility = if (mode == "single" || mode == "trip") View.VISIBLE else View.GONE
        if (leg != startSecondary) {
            startSecondary = leg
            if (leg) styled(startButton, "surface", "outline", "accent", 56) else styled(startButton, "accent", null, "on_accent", 56)
        }
        startButton.update(
            when {
                leg -> "Start from this leg"
                trip -> startLabel(v.resume?.first, if (mode == "trip") v.trip?.legs?.size ?: 1 else (v.opened?.stops ?: 0) + 1)
                else -> "Start"
            },
        )
    }

    /** Words for the trip screen, from the core's totals for the trip. */
    private fun tripWords(sum: JSONObject, names: List<String>, choices: List<Int>, selected: List<Int>, traffic: List<String?> = emptyList()): TripWords {
        val rows = sum.getJSONArray("legs")
        val facts = (0 until rows.length()).map { i ->
            val r = rows.getJSONObject(i)
            val warnings = r.optJSONArray("warnings")?.let { w -> (0 until w.length()).map { w.getString(it) } } ?: emptyList()
            LegFacts(r.getDouble("minutes"), r.getDouble("km"), r.optInt("stay", 0), warnings, r.optString("walks").takeIf { it.isNotEmpty() }, r.optString("access").takeIf { it.isNotEmpty() })
        }
        return describeTrip(sum.getDouble("durationMinutes"), sum.getDouble("distanceKm"), sum.optDouble("waiting", 0.0), sum.optBoolean("ferry"), facts, names, choices, selected, traffic)
    }

    /** The totals and one row for each leg; each row is one button that opens its leg. */
    private fun drawTripRows(words: TripWords, key: List<Any?>, kinds: List<String?> = emptyList(), traffic: List<String?> = emptyList()) {
        tripTime.update(words.time)
        tripKm.update(words.distance)
        (tripTime.parent as View).contentDescription = words.spoken
        tripStays.update(words.stays ?: "")
        tripStays.visibility = if (words.stays == null) View.GONE else View.VISIBLE
        tripFerry.update(words.ferry ?: "")
        tripFerry.visibility = if (words.ferry == null) View.GONE else View.VISIBLE
        if (shownTrip == key && legList.childCount > 0) return
        shownTrip = key
        legList.removeAllViews()
        val last = words.legs.size - 1
        words.legs.forEachIndexed { k, leg ->
            val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            val top = LinearLayout(this).apply { orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL }
            top.addView(label(leg.name, 16f, bold = true), LinearLayout.LayoutParams(if (bigText) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, if (bigText) 0f else 1f))
            top.addView(label(leg.time, 16f, bold = true))
            body.addView(top)
            body.addView(label(leg.detail, 14f, colour = "muted"))
            for (line in leg.lines) body.addView(label(line, 14f, colour = "muted"))
            if (leg.chips.isNotEmpty()) {
                val chipsRow = HorizontalChips(this)
                val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                leg.chips.forEachIndexed { i, c ->
                    // The traffic chip is last, as on a route card, with its triangle when there is a report.
                    val kind = if (traffic.getOrNull(k) != null && i == leg.chips.size - 1) kinds.getOrNull(k) else null
                    val made = chip(c, false).apply {
                        if (kind != null) {
                            setCompoundDrawablesRelative(Triangle(col(reportColour(kind)), dp(12)).also { it.setBounds(0, 0, dp(12), dp(12)) }, null, null, null)
                            compoundDrawablePadding = dp(6)
                        }
                    }
                    row.addView(made, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
                }
                chipsRow.addView(row)
                body.addView(chipsRow, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
            }
            body.addView(label(leg.choice, 14f, colour = "accent"))
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                isClickable = true
                isFocusable = true
                setPadding(dp(16), dp(16), dp(16), dp(16))
                background = withFocus(this@MainActivity, shape(this@MainActivity, "surface", "outline", 1, 12), 12)
                addView(BadgeView(context, if (k == last) 0 else k + 1), LinearLayout.LayoutParams(dp(28), dp(28)).apply { marginEnd = dp(12); topMargin = dp(2) })
                addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                // One node for the whole row, a button, with every visible word in its name.
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
                contentDescription = leg.label
                for (i in 0 until childCount) getChildAt(i).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = Button::class.java.name
                        info.addAction(AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, "open the leg's routes and directions"))
                    }
                }
                setOnClickListener { openLeg(k) }
            }
            legList.addView(card, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(6), 0, dp(6)) })
        }
    }

    private fun openLeg(k: Int) {
        v.openLeg(k)
        render()
        // A leg view opens at its heading, not at the trip list's scroll position.
        generateSequence(routesTo.parent) { it.parent }.filterIsInstance<ScrollView>().forEach { it.scrollTo(0, 0) }
        routesTo.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED)
    }

    private fun stopMarks(places: List<Place>) = places.mapIndexed { i, p -> StopMark(p.lat, p.lon, i + 1) }

    private fun renderTrip(t: OpenTrip) {
        setMode("trip")
        val n = t.stops.size
        routesTo.update("Trip to ${t.to.name}")
        routesFrom.update("From ${t.from.name} · $n ${if (n == 1) "stop" else "stops"} · " + modeNames[t.mode])
        routesMap.data = MapData(
            routes = t.legs.map { flatten(it.summary.getJSONObject(it.selected).getJSONArray("path")) },
            all = true,
            start = doubleArrayOf(t.from.lat, t.from.lon),
            end = doubleArrayOf(t.to.lat, t.to.lon),
            stops = stopMarks(t.stops),
        )
        val sum = v.tripSummary() ?: return
        val checked = v.legTraffic()
        drawTripRows(
            tripWords(sum, t.names, t.legs.map { it.summary.length() }, t.legs.map { it.selected }, checked.map { it.first }),
            listOf(t, v.tripRev, v.trafficRev, bigText), checked.map { it.second }, checked.map { it.first },
        )
        tripStays.contentDescription = null
        renderTraffic(emptyList(), v.now())
        returnTo?.let { k ->
            returnTo = null
            legList.getChildAt(k)?.let { it.requestFocus(); it.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED) }
        }
    }

    /** The saved trip opened: its totals from the core, its legs as rows with no choice to make. */
    private fun renderSavedTrip(saved: Saved.Journey) {
        val info = v.openedInfo ?: return
        setMode("savedtrip")
        routesTo.update("Trip to ${saved.name}")
        routesFrom.update(modeNames[saved.mode] + " · ${saved.stops} " + (if (saved.stops == 1) "stop" else "stops") + " · saved route")
        val parts = JSONObject(saved.journey).getJSONArray("parts")
        val paths = (0 until parts.length()).map { flatten(parts.getJSONObject(it).getJSONArray("path")) }
        val names = (0 until parts.length()).map { parts.getJSONObject(it).getString("name") }
        routesMap.data = MapData(
            routes = paths,
            all = true,
            start = doubleArrayOf(paths.first()[0], paths.first()[1]),
            end = doubleArrayOf(paths.last()[paths.last().size - 2], paths.last()[paths.last().size - 1]),
            stops = paths.dropLast(1).mapIndexed { i, p -> StopMark(p[p.size - 2], p[p.size - 1], i + 1) },
        )
        drawTripRows(tripWords(info, names, names.map { 1 }, names.map { 0 }), listOf(saved, v.tripRev, bigText))
        renderTraffic(emptyList(), v.now())
        returnTo?.let { k ->
            returnTo = null
            legList.getChildAt(k)?.let { it.requestFocus(); it.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED) }
        }
    }

    /** One leg of the saved trip: its one card, and its directions from the core. */
    private fun renderSavedLeg(saved: Saved.Journey, k: Int) {
        val info = v.openedInfo ?: return
        setMode("savedleg")
        val parts = JSONObject(saved.journey).getJSONArray("parts")
        val n = parts.length()
        val to = parts.getJSONObject(k).getString("name")
        val from = if (k == 0) "Start" else parts.getJSONObject(k - 1).getString("name")
        routesTo.update("Leg ${k + 1} of $n")
        routesFrom.update("$from to $to · " + modeNames[saved.mode])
        val row = info.getJSONArray("legs").getJSONObject(k)
        legLine.update(legFigure(row.getDouble("minutes"), row.getDouble("km"), row.optString("walks").isNotEmpty()))
        val path = flatten(parts.getJSONObject(k).getJSONArray("path"))
        val marks = listOfNotNull(
            if (k > 0) StopMark(path[0], path[1], k) else null,
            if (k < n - 1) StopMark(path[path.size - 2], path[path.size - 1], k + 1) else null,
        )
        routesMap.data = MapData(
            routes = listOf(path),
            start = if (k == 0) doubleArrayOf(path[0], path[1]) else null,
            end = if (k == n - 1) doubleArrayOf(path[path.size - 2], path[path.size - 1]) else null,
            stops = marks,
        )
        drawn = null
        routeList.removeAllViews()
        val time = duration(row.getDouble("minutes"))
        val length = distance(row.getDouble("km") * 1000)
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            background = shape(this@MainActivity, "accent_container", "accent", 2, 12)
            val top = LinearLayout(context).apply { orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL }
            top.addView(label(time, 24f, bold = true), LinearLayout.LayoutParams(if (bigText) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, if (bigText) 0f else 1f))
            top.addView(label(length, 16f, colour = "muted"))
            addView(top)
            addView(label("Saved on this device", 14f, colour = "muted"))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            contentDescription = listOf(time, length, "saved on this device").joinToString(", ")
            for (i in 0 until childCount) getChildAt(i).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        routeList.addView(card, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(6), 0, dp(6)) })
        walksBox.visibility = View.GONE
        renderTraffic(emptyList(), v.now())
        drawStepsFrom { NavCore.guidePart(saved.journey, k, NavCore.Stage.ROAD) }
    }

    private fun renderRoutes() {
        val opened = v.opened
        val t = v.trip
        if (t != null && v.leg == null) return renderTrip(t)
        if (opened?.trip == true) return v.leg?.let { renderSavedLeg(opened, it) } ?: renderSavedTrip(opened)
        if (opened != null) return renderSavedRoute()
        val plan = v.plan ?: return
        val leg = v.leg
        if (t != null && leg != null) {
            setMode("leg")
            val l = t.legs[leg]
            routesTo.update("Leg ${leg + 1} of ${t.legs.size}")
            routesFrom.update("${l.from.name} to ${l.to.name} · " + modeNames[t.mode])
            val mine = v.tripSummary()?.getJSONArray("legs")?.getJSONObject(leg)
            if (mine != null) legLine.update(legFigure(mine.getDouble("minutes"), mine.getDouble("km"), mine.optString("walks").isNotEmpty()))
        } else {
            setMode("single")
            routesTo.update("Routes to ${v.planTo}")
            routesFrom.update("From ${v.fromText} · " + modeNames[v.mode])
        }
        val paths = (0 until v.summary.length()).map { flatten(v.summary.getJSONObject(it).getJSONArray("path")) }
        val now = v.now()
        val judged = v.judgedHere()
        // The chosen route's reports, listed below and pinned on the map.
        val chosenReports = judged?.routes?.getOrNull(v.selected) ?: emptyList()
        // A leg between stops shows the stops' own markers at its ends; only the first leg starts at the traveller's pin.
        val last = (t?.legs?.size ?: 1) - 1
        val here = if (t != null && leg != null) t.legs[leg] else null
        routesMap.data = MapData(
            routes = paths,
            selected = v.selected,
            start = if (here != null) (if (leg == 0) doubleArrayOf(here.from.lat, here.from.lon) else null) else v.from?.let { doubleArrayOf(it.lat, it.lon) },
            end = if (here != null) (if (leg == last) doubleArrayOf(here.to.lat, here.to.lon) else null) else v.to?.let { doubleArrayOf(it.lat, it.lon) },
            stops = listOfNotNull(
                if (here != null && leg!! > 0) StopMark(here.from.lat, here.from.lon, leg) else null,
                if (here != null && leg!! < last) StopMark(here.to.lat, here.to.lon, leg + 1) else null,
            ),
            pins = chosenReports.map { r ->
                val at = r.optJSONArray("at")
                Pin(at?.getDouble(0) ?: r.getDouble("lat"), at?.getDouble(1) ?: r.getDouble("lon"), r.optString("kind"))
            },
        )
        renderWalks()
        val key = listOf(plan, v.selected, v.trafficRev, v.summaryRev, v.leg)
        if (drawn == key && routeList.childCount > 0) return
        drawn = key
        renderTraffic(chosenReports, now)
        routeList.removeAllViews()
        for (i in 0 until v.summary.length()) {
            val route = v.summary.getJSONObject(i)
            val chosen = i == v.selected
            val time = duration(route.getDouble("seconds") / 60)
            val length = distance(route.getDouble("metres"))
            val slower = if (route.getDouble("slowerSeconds") >= 30) duration(route.getDouble("slowerSeconds") / 60) + " slower" else null
            val viaArray = route.getJSONArray("via")
            val via = if (viaArray.length() > 0) "via " + (0 until min(2, viaArray.length())).joinToString(" and ") { viaArray.getString(it) } else null
            val reasons = route.getJSONArray("reasons").let { r -> (0 until r.length()).map { r.getString(it) } }
            val gaps = route.getJSONArray("gaps")
            val ends = if (t != null && leg != null) legEnds(leg, t.legs.size) else Pair("your start", "the destination")
            val missed = missedWay(gaps.getDouble(0), gaps.getDouble(1), ends.first, ends.second)
            val walks = route.optString("walks").takeIf { it.isNotEmpty() }
            val flags = listOfNotNull(
                if (route.optBoolean("toll")) "Tolls" else null,
                if (route.optBoolean("motorway")) "Motorway" else null,
                if (route.optBoolean("ferry")) "Ferry" else null,
            )
            val reports = judged?.routes?.getOrNull(i) ?: emptyList()
            val tag = judged?.let { reportTag(reports, it.cover.getOrNull(i), now) }
            // The traffic tag is always last, in the card and in what it says.
            val spoken = (listOf(time, length) + reasons.map { it.lowercase(Locale.UK) } + flags.map { it.lowercase(Locale.UK) } + listOfNotNull(slower, via, walks, missed?.lowercase(Locale.UK), tag)).joinToString(", ")
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                isClickable = true
                isFocusable = true
                setPadding(dp(16), dp(16), dp(16), dp(16))
                background = withFocus(this@MainActivity,
                    if (chosen) shape(this@MainActivity, "accent_container", "accent", 2, 12) else shape(this@MainActivity, "surface", "outline", 1, 12), 12)
                if (v.summary.length() > 1) addView(mark().also { it.isChecked = chosen }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(8) })
                val body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                // Cards stack the time above the distance at large text.
                val top = LinearLayout(context).apply { orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL }
                top.addView(label(time, 24f, bold = true), LinearLayout.LayoutParams(if (bigText) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, if (bigText) 0f else 1f))
                top.addView(label(length, 16f, colour = "muted"))
                body.addView(top)
                slower?.let { body.addView(label(it, 14f, colour = "muted")) }
                via?.let { body.addView(label(it, 14f, colour = "muted")) }
                walks?.let { body.addView(label(it, 14f, colour = "muted")) }
                missed?.let { body.addView(label(it, 14f, colour = "muted")) }
                if (reasons.isNotEmpty() || flags.isNotEmpty()) {
                    val chipsRow = HorizontalChips(context)
                    val row = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL }
                    for (r in reasons) row.addView(chip(r, true, onChosen = chosen), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
                    for (f in flags) row.addView(chip(f, false), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(6) })
                    chipsRow.addView(row)
                    body.addView(chipsRow, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
                }
                if (tag != null) {
                    // Outlined like a flag, with the report's triangle when there are reports.
                    val kind = reports.firstOrNull()?.optString("kind")
                    val chip = chip(tag, false).apply {
                        if (kind != null) {
                            setCompoundDrawablesRelative(Triangle(col(reportColour(kind)), dp(12)).also { it.setBounds(0, 0, dp(12), dp(12)) }, null, null, null)
                            compoundDrawablePadding = dp(6)
                        }
                    }
                    body.addView(chip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
                }
                addView(body, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                // One node for the whole card: a radio button, checked or not, with every fact in its text.
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
                for (k in 0 until childCount) getChildAt(k).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                accessibilityDelegate = object : View.AccessibilityDelegate() {
                    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                        super.onInitializeAccessibilityNodeInfo(host, info)
                        info.className = RadioButton::class.java.name
                        info.text = spoken
                        info.isCheckable = true
                        info.isChecked = chosen
                    }
                }
                setOnClickListener {
                    if (!chosen) buzz(Buzz.SELECT)
                    v.selected = i
                    v.syncLeg()
                    renderRoutes()
                }
            }
            routeList.addView(card, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(6), 0, dp(6)) })
        }
        drawSteps(plan.journey(v.selected, v.planTo))
    }

    private fun drawSteps(journey: String) = drawStepsFrom { NavCore.guide(journey) }

    private val modeNames = mapOf("drive" to "Car", "cycle" to "Bike", "walk" to "On foot")

    /** The Walking section: offered for the chosen route while a gap is unchecked, then its walks. */
    private fun renderWalks() {
        val route = v.summary.optJSONObject(v.selected)
        // Only the first leg of a trip starts at the traveller's own pin.
        val first = route?.optBoolean("checkFirstWalk") == true && (v.leg ?: 0) == 0
        val last = route?.optBoolean("checkWalk") == true
        val walks = route?.optString("walks")?.takeIf { it.isNotEmpty() }
        walksBox.visibility = if (v.plan != null && Service.connected && (first || last || walks != null)) View.VISIBLE else View.GONE
        firstWalkButton.visibility = if (first) View.VISIBLE else View.GONE
        walkButton.visibility = if (last) View.VISIBLE else View.GONE
        firstWalkButton.isEnabled = !v.checkingWalk
        walkButton.isEnabled = !v.checkingWalk
        val access = if ((v.trip?.mode ?: v.mode) == "cycle") "Check cycle parking and access." else "Check parking and access."
        walksNote.update(if (walks != null) "$walks. $access" else "Optional. A walking route across the gap, asked for separately.")
    }

    /** Check a walk for the chosen route; asked about every time, as it sends two points. */
    private fun checkWalk(stage: NavCore.Stage) {
        if (v.checkingWalk) return
        val route = v.summary.optJSONObject(v.selected) ?: return
        val first = stage == NavCore.Stage.FIRST_WALK
        val gap = route.getJSONArray("gaps").getInt(if (first) 0 else 1)
        // A leg of a trip says so, and a leg that ends at a stop names it.
        val t = v.trip
        val at = v.leg
        val where = if (t == null || at == null) "" else if (at < t.legs.size - 1) "|stop:${at + 1}" else "|trip"
        ask(stage.key, gap.toString() + where) {
            v.checkWalk(stage)
            render()
        }
    }

    /** The Traffic section: its button and note, and the chosen route's reports. A saved route says its reports are not kept. */
    private fun renderTraffic(reports: List<JSONObject>, now: Long) {
        val saved = v.opened != null
        val trip = v.trip
        // A car trip offers one check on its own screen; a leg view lists the chosen option's reports once checked.
        val inLeg = trip != null && v.leg != null
        trafficBox.visibility = when {
            trafficSources().isEmpty() -> View.GONE
            saved && v.leg != null -> View.GONE
            inLeg -> if (v.traffic != null) View.VISIBLE else View.GONE
            trip != null -> if (trip.mode == "drive") View.VISIBLE else View.GONE
            saved || v.mode == "drive" -> View.VISIBLE
            else -> View.GONE
        }
        trafficHead.update(if (inLeg) "Reports on this leg" else "Traffic")
        trafficHead.visibility = if (saved) View.GONE else View.VISIBLE
        trafficButton.visibility = if (saved || inLeg) View.GONE else View.VISIBLE
        trafficButton.isEnabled = !v.trafficBusy
        trafficButton.update(if (v.traffic != null) "Check again" else "Check traffic reports")
        trafficNote.update(if (v.opened?.trip == true) "Saved trip. Traffic reports are not stored with it." else if (saved) "Saved route. Traffic reports are not stored with it." else if (v.traffic == null && !v.trafficBusy && v.trafficNote in setOf(TRAFFIC_NOTE, TRAFFIC_NOTE_WALES, TRAFFIC_NOTE_SCOTLAND)) trafficHint() else v.trafficNote)
        alertList.removeAllViews()
        for (r in reports) {
            val kind = r.optString("kind")
            val text = SpannableStringBuilder(reportLabel(r, now) + " · " + distance(r.optDouble("metres", 0.0)) + " along").apply {
                setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                append("\n" + reportText(r, now))
            }
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(8), 0, dp(8))
                addView(View(context).apply { background = Triangle(col(reportColour(kind)), dp(14)) }, LinearLayout.LayoutParams(dp(14), dp(14)).apply { topMargin = dp(5); marginEnd = dp(10) })
                addView(label(text, 15f).also { it.setPadding(0, 0, 0, 0) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                // One node for the report.
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
                contentDescription = text.toString().replace("\n", ". ")
                for (k in 0 until childCount) getChildAt(k).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            }
            alertList.addView(row)
        }
    }

    /** Check the traffic reports: asked once a visit, and nothing is requested before the answer. */
    private fun checkTraffic() = ask("traffic") {
        v.checkTraffic()
        render()
    }

    /** The saved route opened: one card with no choice to make, its map and its directions. */
    private fun renderSavedRoute() {
        val saved = v.opened ?: return
        val info = v.openedInfo ?: return
        setMode("saved")
        routesTo.update("Saved route to ${saved.name}")
        routesFrom.update(modeNames[saved.mode] + " · saved " + savedDate(saved.savedAt))
        val path = flatten(info.getJSONArray("path"))
        routesMap.data = MapData(routes = listOf(path), start = doubleArrayOf(path[0], path[1]), end = doubleArrayOf(path[path.size - 2], path[path.size - 1]))
        drawn = null
        routeList.removeAllViews()
        val time = duration(info.getDouble("minutes"))
        val length = distance(info.getDouble("metres"))
        val walks = info.optString("walks").takeIf { it.isNotEmpty() }
        walksBox.visibility = View.GONE
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            background = shape(this@MainActivity, "accent_container", "accent", 2, 12)
            val top = LinearLayout(context).apply { orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL }
            top.addView(label(time, 24f, bold = true), LinearLayout.LayoutParams(if (bigText) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, if (bigText) 0f else 1f))
            top.addView(label(length, 16f, colour = "muted"))
            addView(top)
            walks?.let { addView(label(it, 14f, colour = "muted")) }
            addView(label("Saved on this device", 14f, colour = "muted"))
            // One node, reading as the card does.
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            contentDescription = listOfNotNull(time, length, walks, "saved on this device").joinToString(", ")
            for (k in 0 until childCount) getChildAt(k).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        routeList.addView(card, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, dp(6), 0, dp(6)) })
        renderTraffic(emptyList(), v.now())
        drawSteps(saved.journey)
    }

    private fun savedDate(at: Long) = SimpleDateFormat("d MMM yyyy", Locale.UK).format(Date(at))

    /** The directions for a journey, with the distance of each leg. */
    private fun drawStepsFrom(open: () -> NavCore.Guide) {
        stepList.removeAllViews()
        val guide = runCatching { open() }.getOrNull() ?: return
        try {
            val steps = (parsed(guide.info()) as JSONObject).getJSONArray("steps")
            val starts = (0 until steps.length()).map { steps.getJSONObject(it).getDouble("metres") }
            val between = legs(starts)
            for (i in 0 until steps.length()) {
                val step = steps.getJSONObject(i)
                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.TOP
                    setPadding(0, dp(8), 0, dp(8))
                }
                val glyph = glyphFor(step.takeIf { it.has("type") }?.getInt("type"))
                // Rows with no glyph keep an empty 32-wide gutter.
                row.addView(TurnView(this).also { it.show(glyph, "ink") }, LinearLayout.LayoutParams(dp(32), dp(32)).apply { marginEnd = dp(12) })
                row.addView(label(step.getString("text"), 15f), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                val leg = between[i]
                if (leg != null) row.addView(label(distance(leg), 14f, colour = "muted"))
                row.contentDescription = step.getString("text") + (if (leg != null) " " + spokenDistance(leg) else "")
                stepList.addView(row)
            }
        } finally {
            guide.close()
        }
    }

    private fun spokenDistance(m: Double) = distance(m).replace(" m", " metres").replace(" km", " kilometres")

    // ---------- Guidance ----------
    private class Sizes(val glyph: Int, val dist: Float, val instruction: Float, val then: Float, val thenGlyph: Int, val mapMin: Int)

    private fun sizes() = when {
        landscape && shortHeight -> Sizes(96, 56f, 24f, 18f, 36, 120)
        widthDp >= 840 -> Sizes(160, 80f, 34f, 22f, 48, 240)
        widthDp >= 600 -> Sizes(136, 72f, 32f, 22f, 44, 200)
        else -> Sizes(112, 64f, 28f, 20f, 40, 160)
    }

    /** Guidance text: the distance is capped at 1.3 times and the instruction at 1.6 times the system size. */
    private fun big(text: CharSequence, size: Float, cap: Float, colour: String, bold: Boolean = true) = TextView(this).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_DIP, size * min(fontScale, cap))
        setTextColor(col(colour))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, 0, 0, 0)
    }

    private fun buildGuide(): View {
        val s = sizes()
        val sideBySide = twoPane
        turn = TurnView(this)
        turnDistance = big("", s.dist, 1.3f, "guide_ink").apply { setFontFeatureSettings("tnum"); includeFontPadding = false }
        turnText = big("", s.instruction, 1.6f, "guide_ink")
        thenGlyph = TurnView(this)
        then = label("", s.then, colour = "guide_muted")
        caution = View(this).apply { setBackgroundColor(col("guide_caution")); visibility = View.GONE }
        val headRow = LinearLayout(this).apply {
            orientation = if (bigText && !sideBySide) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(turn, LinearLayout.LayoutParams(dp(s.glyph), dp(s.glyph)).apply { if (!(bigText && !sideBySide)) marginEnd = dp(16) })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                // Distance, then instruction: read in that order.
                addView(turnDistance)
                addView(turnText)
            }, LinearLayout.LayoutParams(if (bigText && !sideBySide) MATCH else 0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        // Lanes ahead: when and which lanes, then the diagram; stacked when it would squeeze the words.
        lanesWhen = label("", s.then, colour = "guide_muted")
        lanesChoice = label("", s.then, colour = "guide_ink").apply { setTypeface(typeface, Typeface.BOLD) }
        lanesRow = LaneRowView(this)
        lanesBox = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(16), 0, 0)
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(lanesWhen)
                addView(lanesChoice)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(16) })
            addView(lanesRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            visibility = View.GONE
        }
        lanesRule = View(this).apply { setBackgroundColor(col("guide_divider")); visibility = View.GONE }
        thenRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(16), 0, 0)
            addView(thenGlyph, LinearLayout.LayoutParams(dp(s.thenGlyph), dp(s.thenGlyph)).apply { marginEnd = dp(12) })
            addView(then, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        val inner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val side = dp(if (widthDp >= 600) 24 else 20)
            setPadding(side, dp(if (landscape && shortHeight) 12 else 20), side, dp(20))
            addView(headRow)
            addView(lanesRule, LinearLayout.LayoutParams(MATCH, dp(1)).apply { topMargin = dp(16) })
            addView(lanesBox, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(View(context).apply { setBackgroundColor(col("guide_divider")) }, LinearLayout.LayoutParams(MATCH, dp(1)).apply { topMargin = dp(16) })
            addView(thenRow)
        }
        val corners = dp(24).toFloat()
        panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                setColor(col("guide_panel"))
                cornerRadii = if (sideBySide) floatArrayOf(0f, 0f, corners, corners, corners, corners, 0f, 0f) else floatArrayOf(0f, 0f, 0f, 0f, corners, corners, corners, corners)
            }
            clipToOutline = true
            // Side by side the panel fills the height, and the caution band keeps to its bottom edge.
            addView(inner, LinearLayout.LayoutParams(MATCH, if (sideBySide) 0 else ViewGroup.LayoutParams.WRAP_CONTENT, if (sideBySide) 1f else 0f))
            // Beside a cutout the band still runs to the screen edge, through the panel's inset.
            clipToPadding = false
            addView(caution, LinearLayout.LayoutParams(MATCH, dp(6)).apply { if (sideBySide) marginStart = -insets[0] })
            accessibilityPaneTitle = "Next turn"
        }
        guideStatus = live(TextView(this).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, s.then)
            setTextColor(col("guide_ink"))
            background = shape(this@MainActivity, "guide_panel", radiusDp = 12)
            setPadding(dp(16), dp(10), dp(16), dp(10))
            visibility = View.GONE
        })
        guideMap = MapHolder(this, guidance = true).also { holders.add(it) }
        guideMap.source = { if (Street.on(this) && Street.hasCorridor(this)) Street.corridorTiles(this) else null }
        guideMap.mode = v.mode
        eta = TextView(this).apply { setTextColor(col("guide_text")); setPadding(0, 0, 0, 0) }
        remaining = big("", s.then, 99f, "guide_subtle", bold = false)
        arrival = big("", s.then, 99f, "guide_text", bold = false).apply { visibility = View.GONE }
        finishLine = big("", s.then, 99f, "guide_subtle", bold = false).apply { visibility = View.GONE }
        tripBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(eta)
            addView(remaining)
            addView(finishLine)
            addView(arrival)
        }
        voiceSwitch = Switch(this).apply {
            text = "Voice"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            setTextColor(col("guide_text"))
            minHeight = dp(56)
            trackTintList = ColorStateList.valueOf(col("outline"))
            thumbTintList = ColorStateList.valueOf(Color.WHITE)
            setOnCheckedChangeListener { _, _ -> if (!quiet) v.toggleVoice(this@MainActivity) }
        }
        stopButton = styled(Button(this).also { it.text = "Stop" }, "guide_panel", if (isNight()) "outline" else null, "guide_ink", 56).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            setOnClickListener { stop() }
        }
        // Off route only, and asked about every time: it sends the current position.
        rerouteButton = styled(Button(this).also { it.text = "New route from here" }, "guide_action", null, "guide_on_action", 56).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            visibility = View.GONE
            setOnClickListener { reroute() }
        }
        nextButton = styled(Button(this), "guide_action", null, "guide_on_action", 56).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            visibility = View.GONE
            setOnClickListener { nextStage() }
        }
        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(voiceSwitch, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(stopButton, LinearLayout.LayoutParams(dp(132), dp(56)))
        }
        // At large text the controls are pinned under the scrolling content, so Stop is always in view.
        val side = dp(if (widthDp >= 600) 24 else 20)
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(side, dp(12), side, if (bigText) 0 else dp(16))
            // Portrait puts the new-route button above the trip; side by side, below it.
            if (!bigText && !sideBySide) {
                addView(rerouteButton, LinearLayout.LayoutParams(MATCH, dp(56)).apply { bottomMargin = dp(12) })
                addView(nextButton, LinearLayout.LayoutParams(MATCH, dp(56)).apply { bottomMargin = dp(12) })
            }
            addView(tripBox)
            if (!bigText && sideBySide) {
                addView(rerouteButton, LinearLayout.LayoutParams(MATCH, dp(56)).apply { topMargin = dp(12) })
                addView(nextButton, LinearLayout.LayoutParams(MATCH, dp(56)).apply { topMargin = dp(12) })
            }
            if (!bigText) addView(controls, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        }
        val pinnedControls = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(col("guide_canvas"))
            setPadding(side, dp(8), side, dp(16))
            if (bigText) addView(rerouteButton, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(8) })
            if (bigText) addView(nextButton, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(8) })
            if (bigText) addView(controls, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        val mapBox = FrameLayout(this).apply {
            addView(guideMap, FrameLayout.LayoutParams(MATCH, MATCH))
            addView(guideStatus, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { setMargins(dp(16), dp(12), dp(16), 0) })
        }
        val canvas = col("guide_canvas")
        return when {
            // Large text in two panes: the panel scrolls on the left, the trip and Stop scroll on the right.
            bigText && sideBySide -> LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setBackgroundColor(canvas)
                addView(ScrollView(context).apply {
                    isFillViewport = true
                    addView(panel.also { it.setPadding(insets[0], insets[1], 0, 0) }, FrameLayout.LayoutParams(MATCH, MATCH))
                }, LinearLayout.LayoutParams(0, MATCH, 55f))
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, insets[1], insets[2], insets[3])
                    addView(ScrollView(context).apply {
                        addView(LinearLayout(context).apply {
                            orientation = LinearLayout.VERTICAL
                            addView(guideStatus.also { (it.parent as? ViewGroup)?.removeView(it) }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(dp(16), dp(12), dp(16), 0) })
                            addView(bar)
                        })
                    }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                    addView(pinnedControls)
                }, LinearLayout.LayoutParams(0, MATCH, 45f))
                guideMap.visibility = View.GONE
            }
            // Large text, portrait: the panel, banner and trip scroll together; Voice and Stop stay pinned below.
            bigText -> LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(canvas)
                setPadding(insets[0], 0, insets[2], insets[3])
                // The map repeats nothing essential, so it goes first at large sizes.
                addView(ScrollView(context).apply {
                    addView(LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        addView(panel.also { it.setPadding(0, insets[1], 0, 0) }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
                        addView(guideStatus.also { (it.parent as? ViewGroup)?.removeView(it) }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(dp(16), dp(12), dp(16), 0) })
                        addView(bar)
                    })
                }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(pinnedControls)
                guideMap.visibility = View.GONE
            }
            sideBySide -> LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setBackgroundColor(canvas)
                // The panel runs to the screen edge, and its content sits inside the cutout.
                setPadding(0, 0, insets[2], 0)
                addView(ScrollView(context).apply {
                    isFillViewport = true
                    addView(panel.also { it.setPadding(insets[0], insets[1], 0, 0) }, FrameLayout.LayoutParams(MATCH, MATCH))
                }, LinearLayout.LayoutParams(0, MATCH, 45f))
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, insets[1], 0, insets[3])
                    addView(mapBox, LinearLayout.LayoutParams(MATCH, 0, 1f))
                    addView(bar)
                }, LinearLayout.LayoutParams(0, MATCH, 55f))
            }
            else -> LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(canvas)
                setPadding(insets[0], 0, insets[2], insets[3])
                addView(panel.also { it.setPadding(0, insets[1], 0, 0) }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
                addView(mapBox, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(bar)
            }
        }
    }

    private fun isNight() = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    /** Draw the guidance; called on every position. */
    fun renderGuide() {
        val g = v.guide
        val s = sizes()
        val glyph = glyphFor(g.type, g.exit)
        if (g.away) turn.show(null, "guide_caution", "offroute") else turn.show(glyph, "guide_arrow")
        // With no glyph the box goes and the text takes its width.
        turn.visibility = if (g.away || glyph != null) View.VISIBLE else View.GONE
        turnDistance.update(g.distance)
        turnDistance.visibility = if (g.distance.isEmpty()) View.GONE else View.VISIBLE
        turnText.update(g.turn)
        val following = glyphFor(g.thenType)
        // Arrived, or at the end of a stage with another to follow.
        val ended = v.arrived || v.nextStage != null
        val showThen = g.then.isNotEmpty() && !g.away && !ended
        thenRow.visibility = if (showThen) View.VISIBLE else View.GONE
        if (showThen) {
            thenGlyph.show(following, "guide_arrow")
            thenGlyph.visibility = if (following != null) View.VISIBLE else View.GONE
            val words = SpannableStringBuilder("Then ").apply { setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
            words.append(g.then)
            if (g.thenAfter.isNotEmpty()) words.append(g.thenAfter)
            if (then.text.toString() != words.toString()) then.text = words
        }
        val cue = g.lanes?.takeIf { !g.away && !ended }
        lanesBox.visibility = if (cue != null) View.VISIBLE else View.GONE
        lanesRule.visibility = lanesBox.visibility
        if (cue != null) {
            // At the turn itself the turn's own distance says when; "In N m" would repeat it.
            lanesWhen.update(if (cue.atTurn) "" else "In " + distance(cue.until))
            lanesWhen.visibility = if (cue.atTurn) View.GONE else View.VISIBLE
            lanesChoice.update(cue.choice)
            lanesRow.show(cue.lanes, cue.described)
            // Beside the words up to four lanes; more, or large text, go underneath at full width.
            val stacked = bigText || cue.lanes.size > 4
            if (stacked != (lanesBox.orientation == LinearLayout.VERTICAL)) {
                lanesBox.orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
                lanesBox.getChildAt(0).layoutParams = if (stacked) LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT)
                    else LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(16) }
                lanesRow.layoutParams = LinearLayout.LayoutParams(if (stacked) MATCH else ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { if (stacked) topMargin = dp(8) }
            }
        }
        caution.visibility = if (g.away) View.VISIBLE else View.GONE
        // Banner: waiting, uncertain or a message, on guide.panel; an interim off-route line.
        val banner = g.status
        guideStatus.update(banner)
        guideStatus.visibility = if (banner.isEmpty()) View.GONE else View.VISIBLE
        val arrived = v.arrived
        eta.visibility = if (ended) View.GONE else View.VISIBLE
        remaining.visibility = if (ended) View.GONE else View.VISIBLE
        arrival.visibility = if (ended) View.VISIBLE else View.GONE
        arrival.update(g.arrival)
        val muted = g.uncertain || g.away
        val time = g.eta.removePrefix(g.etaLabel)
        val line = SpannableStringBuilder(g.etaLabel).apply {
            setSpan(RelativeSizeSpan(s.then / s.instruction), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(ForegroundColorSpan(col("guide_subtle")), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append(time)
            setSpan(StyleSpan(Typeface.BOLD), length - time.length, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        eta.setTextSize(TypedValue.COMPLEX_UNIT_DIP, s.instruction * min(fontScale, 1.6f))
        eta.setTextColor(col(if (muted) "guide_subtle" else "guide_text"))
        if (eta.text.toString() != line.toString()) eta.text = line
        remaining.update(g.remaining)
        finishLine.update(g.finish)
        finishLine.visibility = if (ended || g.finish.isEmpty()) View.GONE else View.VISIBLE
        // On a stop leg the block is one node, in the words of spec 9.4; the visible lines stay as they are.
        val block = if (ended) null else tripBlockLabel(g.eta, g.remaining, g.finish)
        tripBox.contentDescription = block
        tripBox.importantForAccessibility = if (block != null) View.IMPORTANT_FOR_ACCESSIBILITY_YES else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        for (i in 0 until (tripBox as ViewGroup).childCount) (tripBox as ViewGroup).getChildAt(i).importantForAccessibility =
            if (block != null) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        stopButton.update(if (arrived) "Done" else "Stop")
        rerouteButton.visibility = if (g.away && v.following && Service.connected) View.VISIBLE else View.GONE
        rerouteButton.isEnabled = !v.rerouting
        rerouteButton.update(if (v.rerouting) "Finding a new route…" else "New route from here")
        val next = v.info?.optString("next")?.takeIf { v.nextStage != null && it.isNotEmpty() }
        nextButton.visibility = if (next != null) View.VISIBLE else View.GONE
        if (next != null) nextButton.update(next)
        // A screen reader hears where Next leads: the leg a stop begins.
        val toPart = v.nextPart
        val parts = v.info?.optInt("parts", 1) ?: 1
        nextButton.accessibilityDelegate = if (next != null && toPart != null && toPart != v.info?.optInt("part", 0)) object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.addAction(AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, "start leg ${toPart + 1} of $parts"))
            }
        } else null
        quiet = true
        voiceSwitch.isChecked = v.voiceState == "on"
        quiet = false
        val position = if (g.lat.isNaN()) null else doubleArrayOf(g.lat, g.lon)
        val path = v.info?.optJSONArray("path")?.let { flatten(it) }
        guideMap.data = MapData(
            routes = listOfNotNull(path),
            start = path?.let { doubleArrayOf(it[0], it[1]) },
            end = path?.let { doubleArrayOf(it[it.size - 2], it[it.size - 1]) },
            position = position,
            away = g.away,
            follow = position != null,
            time = (v.lastFix?.third ?: 0.0).toLong(),
        )
        // The map hides below its minimum height, at large text and in tight windows.
        guideMap.visibility = if (bigText || heightDp < s.mapMin + 200 && !twoPane) View.GONE else View.VISIBLE
        // The screen stays on only while following; the window is told only on a change.
        val awake = v.view == "guide" && v.following
        if (awake != keptAwake) {
            keptAwake = awake
            if (awake) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private var keptAwake = false

    /** Light status bar icons on a light screen; always light over the dark manoeuvre panel. */
    private fun statusIcons(lightScreen: Boolean) {
        val light = lightScreen && !isNight()
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.setSystemBarsAppearance(
                if (light) android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS else 0,
                android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
            )
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = if (light) window.decorView.systemUiVisibility or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            else window.decorView.systemUiVisibility and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
        }
    }

    private fun buzz(kind: Buzz) {
        // Haptics only while the app is in front.
        val view = root ?: return
        if (!hasWindowFocus()) return
        val modern = Build.VERSION.SDK_INT >= 30
        view.performHapticFeedback(when (kind) {
            Buzz.SELECT -> HapticFeedbackConstants.CLOCK_TICK
            Buzz.NOW -> if (modern) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
            Buzz.DEVIATION -> if (modern) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
            Buzz.ARRIVED -> if (modern) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
        })
    }

    // ---------- Your service ----------
    private lateinit var serviceView: View
    private lateinit var svcIntro: TextView
    private lateinit var svcStatusView: TextView
    private lateinit var svcHave: LinearLayout
    private lateinit var svcFacts: LinearLayout
    private lateinit var svcFeatures: LinearLayout
    private lateinit var svcSees: TextView
    private lateinit var svcCredits: LinearLayout
    private lateinit var svcTest: Button
    private lateinit var svcTestHint: TextView
    private lateinit var svcConnect: LinearLayout
    private lateinit var svcChangeLede: TextView
    private lateinit var svcPaste: Button
    private lateinit var svcToggle: Button
    private lateinit var svcFormBox: LinearLayout
    private lateinit var svcAddressField: EditText
    private lateinit var svcKeyField: EditText
    private lateinit var svcShow: Button
    private lateinit var svcKeyError: TextView
    private lateinit var svcConnectButton: Button
    private lateinit var svcGuide: LinearLayout
    private var shownService: Any? = null
    private var keyShown = false

    private fun guideHost() = runCatching { java.net.URL(Config.GUIDE_URL).host }.getOrNull()?.takeIf { it.isNotEmpty() }

    private fun buildService(): View {
        val c = column()
        c.addView(if (landscape && shortHeight) label("Your service", 20f, bold = true).apply { isAccessibilityHeading = true } else heading("Your service"))
        svcIntro = label("This app finds routes on a service that you run, or that someone you trust runs for you. Whoever runs it can see the routes you ask for, so the choice is yours.")
        c.addView(svcIntro)
        svcStatusView = live(label("", 16f))
        c.addView(svcStatusView)

        // Connected: facts, features, Test, Change, Forget, who sees, credits.
        svcHave = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcFacts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcFeatures = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcHave.addView(svcFacts)
        svcHave.addView(section("What it offers"))
        svcHave.addView(svcFeatures)
        svcTest = secondary("Test connection") { testService() }
        svcHave.addView(svcTest, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(16) })
        svcTestHint = label("", 14f, colour = "muted")
        svcHave.addView(svcTestHint)
        svcHave.addView(flush(plain("Change service") { v.svcChange = !v.svcChange; render() }), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        svcHave.addView(flush(plain("Forget this service", "danger") { confirmForget() }), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        svcChangeLede = label("", 16f).apply { setPadding(0, dp(8), 0, 0) }
        c.addView(svcHave)

        // Connect: Paste is the one filled button; the address and key sit behind a toggle.
        svcConnect = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcConnect.addView(svcChangeLede)
        svcConnect.addView(section("Connect"))
        svcPaste = primary("Paste pairing link") { pasteLink() }
        svcConnect.addView(svcPaste, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
        svcConnect.addView(label("Copy the link from your service's setup, or open it with your phone's camera.", 14f, colour = "muted"))
        svcToggle = flush(plain("Enter the address and key") { v.svcForm = !v.svcForm; render(); if (v.svcForm) svcAddressField.requestFocus() })
        svcConnect.addView(svcToggle, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        svcFormBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val addressLabel = label("Service address", bold = true)
        svcAddressField = serviceField("https://nav.example.org/rendezvous/", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS, EditorInfo.IME_ACTION_NEXT)
        addressLabel.labelFor = View.generateViewId().also { svcAddressField.id = it }
        svcAddressField.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { v.svcAddress = s.toString(); if (v.svcError.isNotEmpty()) { v.svcError = ""; showKeyError() } }
        })
        svcAddressField.setOnEditorActionListener { _, _, _ -> svcKeyField.requestFocus(); true }
        val keyLabel = label("Key", bold = true).apply { setPadding(0, dp(12), 0, dp(4)) }
        svcKeyField = serviceField("", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS, EditorInfo.IME_ACTION_DONE).apply {
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
            setAutofillHints(View.AUTOFILL_HINT_PASSWORD)
            contentDescription = "Key"
        }
        keyLabel.labelFor = View.generateViewId().also { svcKeyField.id = it }
        svcKeyField.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { if (v.svcError.isNotEmpty()) { v.svcError = ""; showKeyError() } }
        })
        svcKeyField.setOnEditorActionListener { _, _, _ -> submitForm(); true }
        svcShow = flush(plain("Show") { toggleKey() }).apply { contentDescription = "Show key" }
        svcKeyError = live(label("", 14f, colour = "danger"))
        svcConnectButton = secondary("Connect") { submitForm() }
        svcFormBox.addView(addressLabel)
        svcFormBox.addView(svcAddressField)
        svcFormBox.addView(keyLabel)
        val keyRow = LinearLayout(this).apply {
            orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            gravity = if (bigText) Gravity.END else Gravity.CENTER_VERTICAL
        }
        if (bigText) {
            keyRow.addView(svcKeyField, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
            keyRow.addView(svcShow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        } else {
            keyRow.addView(svcKeyField, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            keyRow.addView(svcShow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(12) })
        }
        svcFormBox.addView(keyRow)
        svcFormBox.addView(svcKeyError)
        svcFormBox.addView(svcConnectButton, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        svcConnect.addView(svcFormBox)
        c.addView(svcConnect)

        // How to get one, only before there is one.
        svcGuide = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcGuide.addView(section("No service yet?"))
        listOf(
            "Choose a computer that is always on: a home server, a Raspberry Pi 5 with an SSD, or a server you rent.",
            "Give it a web address with HTTPS.",
            "Install Docker and the Evenway service, then run its setup.",
            "Setup shows a pairing link and a QR code. Open it on this phone.",
        ).forEachIndexed { i, step ->
            svcGuide.addView(LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                addView(label("${i + 1}").apply { setPadding(0, dp(4), 0, dp(4)) }, LinearLayout.LayoutParams(dp(24), ViewGroup.LayoutParams.WRAP_CONTENT))
                addView(label(step), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            })
        }
        svcGuide.addView(label("A rented server or a domain name costs money. The guide names no company.", 14f, colour = "muted").apply { setPadding(0, dp(8), 0, dp(4)) })
        guideHost()?.let { host ->
            svcGuide.addView(flush(plain("Read the setup guide") { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Config.GUIDE_URL))) }))
            svcGuide.addView(label("Opens $host in your browser.", 14f, colour = "muted"))
        }
        c.addView(svcGuide)

        // After the connect form, so Change service reads top to bottom: facts, then who sees, then credits.
        svcSees = label("")
        svcCredits = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        c.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            tag = "sees"
            addView(section("Who sees your routes"))
            addView(svcSees)
            addView(svcCredits)
        })
        val back = ImageButton(this).apply {
            val array = theme.obtainStyledAttributes(intArrayOf(android.R.attr.homeAsUpIndicator))
            setImageDrawable(array.getDrawable(0)?.mutate()?.also { it.setTint(col("ink")) })
            array.recycle()
            contentDescription = "Back"
            background = null
            minimumWidth = dp(48)
            minimumHeight = dp(48)
            setOnClickListener { closeService() }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(insets[0], insets[1], insets[2], 0)
            addView(back, LinearLayout.LayoutParams(dp(48), dp(48)).apply { setMargins(dp(8), dp(4), 0, 0) })
            addView(scroll(c, 640).apply { isFocusableInTouchMode = false }, LinearLayout.LayoutParams(MATCH, 0, 1f))
        }
    }

    /** A text field for the service screen. The key's [type] makes it a password; neither is saved into the instance state. */
    private fun serviceField(hint: String, type: Int, action: Int) = EditText(this).apply {
        this.hint = hint
        setHintTextColor(col("muted"))
        setTextColor(col("ink"))
        inputType = type
        imeOptions = action or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        minHeight = dp(52)
        isSaveEnabled = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        setPadding(dp(16), dp(14), dp(16), dp(14))
        decorate(this, false)
        setOnFocusChangeListener { _, focused ->
            decorate(this, v.svcError.isNotEmpty())
            if (focused) post { requestRectangleOnScreen(android.graphics.Rect(0, 0, width, height), false) }
        }
    }

    private fun toggleKey() {
        keyShown = !keyShown
        val at = svcKeyField.selectionEnd
        svcKeyField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
            (if (keyShown) InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD else InputType.TYPE_TEXT_VARIATION_PASSWORD)
        svcKeyField.setSelection(maxOf(0, at))
        svcShow.text = if (keyShown) "Hide" else "Show"
        svcShow.contentDescription = if (keyShown) "Hide key" else "Show key"
    }

    private fun showKeyError() {
        svcKeyError.update(v.svcError)
        svcKeyError.visibility = if (v.svcError.isEmpty()) View.GONE else View.VISIBLE
        decorate(svcKeyField, v.svcError.isNotEmpty())
        decorate(svcAddressField, v.svcError.isNotEmpty() && v.svcAddress.isNotEmpty())
    }

    private fun renderService() {
        val on = Service.connected
        svcIntro.visibility = if (on) View.GONE else View.VISIBLE
        svcStatusView.update(v.svcStatus)
        svcStatusView.visibility = if (v.svcStatus.isEmpty()) View.GONE else View.VISIBLE
        svcHave.visibility = if (on) View.VISIBLE else View.GONE
        svcConnect.visibility = if (!on || v.svcChange) View.VISIBLE else View.GONE
        svcChangeLede.visibility = if (on) View.VISIBLE else View.GONE
        svcChangeLede.update("Connecting to another service replaces ${Service.host}. Questions you answered for it are asked again.")
        svcGuide.visibility = if (on) View.GONE else View.VISIBLE
        svcFormBox.visibility = if (v.svcForm) View.VISIBLE else View.GONE
        svcToggle.contentDescription = "Enter the address and key, " + if (v.svcForm) "expanded" else "collapsed"
        if (svcAddressField.text.toString() != v.svcAddress) svcAddressField.setText(v.svcAddress)
        showKeyError()
        val busy = v.svcBusy
        for (b in listOf(svcPaste, svcConnectButton, svcTest)) b.isEnabled = !busy
        (svcSees.parent as View).visibility = if (on) View.VISIBLE else View.GONE
        val stale = System.currentTimeMillis() / 60_000
        val key = listOf(Service.base?.toString(), Service.info?.toString(), Service.checked, bigText, stale)
        if (shownService == key) return
        shownService = key
        if (!on) return
        val info = Service.info
        val facts = mutableListOf("Address" to Service.base.toString())
        info?.optString("name")?.takeIf { it.isNotEmpty() }?.let { facts += "Name" to it }
        facts += "Key" to ServiceRules.ending(Service.key ?: "")
        if (Service.checked > 0) facts += "Checked" to ServiceRules.checkedAt(Service.checked)
        svcFacts.removeAllViews()
        for ((name, value) in facts) {
            svcFacts.addView(label(name, 14f, bold = true, colour = "muted").apply { setPadding(0, dp(12), 0, 0) })
            svcFacts.addView(label(value, 16f).apply {
                // A long address wraps at any character; "Ending 0000" holds together.
                breakStrategy = android.text.Layout.BREAK_STRATEGY_SIMPLE
                if (name == "Address") hyphenationFrequency = android.text.Layout.HYPHENATION_FREQUENCY_NONE
            })
        }
        svcFeatures.removeAllViews()
        if (info == null) {
            svcFeatures.addView(label("Use Test connection to see what this service offers.", 14f, colour = "muted"))
        } else {
            val f = info.optJSONObject("features")
            val rows = ServiceRules.featureRows(
                info.optString("graph").ifEmpty { null }, f?.optString("postcodes")?.ifEmpty { null }, f?.optString("fullLists")?.ifEmpty { null },
                f?.optString("trafficWales")?.ifEmpty { null }, f?.optString("trafficScotland")?.ifEmpty { null }, System.currentTimeMillis(),
            )
            for (row in rows) {
                svcFeatures.addView(LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    setPadding(0, dp(6), 0, dp(6))
                    addView(label(if (row.offered) "✓" else "–", 16f, bold = true, colour = if (row.offered) "accent" else "muted").apply { setPadding(0, dp(2), 0, 0) }, LinearLayout.LayoutParams(dp(28), ViewGroup.LayoutParams.WRAP_CONTENT))
                    addView(LinearLayout(context).apply {
                        orientation = LinearLayout.VERTICAL
                        addView(label(row.name, 16f, colour = if (row.offered) "ink" else "muted").apply { setPadding(0, 0, 0, 0) })
                        if (row.detail.isNotEmpty()) addView(label(row.detail, 14f, colour = "muted").apply { setPadding(0, 0, 0, 0) })
                    }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                    // One node for the row, saying whether it is offered in words.
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
                    contentDescription = row.name + (if (row.offered) ", offered" else ", not offered") + (if (row.detail.isNotEmpty()) ". " + row.detail else "")
                    for (k in 0 until childCount) getChildAt(k).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                })
            }
        }
        svcTestHint.update("Sends one request to ${Service.host}.")
        svcSees.update("Whoever runs ${Service.host} sees the start and end of each route you find, your IP address and when you asked. Every device paired with this service uses the same key.")
        svcCredits.removeAllViews()
        val credits = (0 until (info?.optJSONArray("credits")?.length() ?: 0)).map { info!!.getJSONArray("credits").getString(it) } +
            (info?.optString("version")?.takeIf { it.isNotEmpty() }?.let { listOf("Service software $it") } ?: emptyList())
        if (credits.isNotEmpty()) {
            svcCredits.addView(section("Credits from this service"))
            for (line in credits) svcCredits.addView(label(line, 14f, colour = "muted"))
        }
    }

    fun openService(paste: Boolean = false) {
        v.view = "service"
        v.svcStatus = ""
        v.svcError = ""
        render()
        if (paste && !Service.connected) svcPaste.post { svcPaste.requestFocus() }
    }

    private fun closeService() {
        v.view = if (v.hasRoutes) "routes" else "plan"
        v.svcChange = false
        render()
    }

    /** The pairing link on the clipboard, read on this tap only. */
    private fun pasteLink() {
        v.svcStatus = ""
        val clip = (getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager).primaryClip
        val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()?.trim().orEmpty()
        receive(text, typed = false)
    }

    private fun submitForm() {
        val key = svcKeyField.text.toString().trim()
        val address = svcAddressField.text.toString().trim()
        if (key.isEmpty() || !(ServiceRules.isKey(key) || Regex("^(https?|evenway):", RegexOption.IGNORE_CASE).containsMatchIn(key))) {
            v.svcError = ServiceRules.text(Kind.KEY_SHAPE)
            return render()
        }
        if (address.isEmpty() && ServiceRules.isKey(key) && !Service.connected) {
            v.svcError = "Enter the service address too."
            return render()
        }
        if (ServiceRules.isKey(key)) {
            val base = if (address.isNotEmpty()) address else Service.base.toString()
            val url = try { ServiceRules.normalise(base, Service.loopback) } catch (e: ServiceFailure) { v.svcError = e.message ?: ""; return render() }
            return connectTo(url, key)
        }
        receive(key, typed = true)
    }

    /** Read pasted, typed or opened text as a pairing link, then ask before anything is sent. */
    fun receive(text: String, typed: Boolean) {
        val looks = Regex("^(https?|evenway):", RegexOption.IGNORE_CASE).containsMatchIn(text) || Regex("^[A-Za-z0-9_=-]{32,}$").matches(text)
        if (text.isEmpty() || (!typed && !looks)) {
            v.svcStatus = "The clipboard has no pairing link. Copy it from your service's setup, or enter the address and key."
            return render()
        }
        val link = try { parsed(NavCore.pairing(text, Service.loopback)) as JSONObject } catch (e: Exception) {
            val words = e.message ?: ServiceRules.text(Kind.LINK)
            if (typed) v.svcError = words else v.svcStatus = words
            return render()
        }
        val key = link.getString("key")
        val named = link.optString("service").ifEmpty { null }
        val address = named ?: v.svcAddress.trim().ifEmpty { null } ?: Service.base?.toString()
        if (address == null) {
            v.svcForm = true
            v.svcStatus = "This is only a key. Enter the service address with it."
            return render()
        }
        val url = try { ServiceRules.normalise(address, Service.loopback) } catch (e: ServiceFailure) {
            v.svcForm = true
            v.svcError = e.message ?: ""
            return render()
        }
        connectTo(url, key)
    }

    /** Ask, then read the service's information file with the new key. The old service stays until the new one answers. */
    private fun connectTo(address: String, secret: String) {
        val url = java.net.URL(address)
        val host = ServiceRules.hostOf(url)
        val old = if (Service.connected) Service.host else ""
        v.svcError = ""
        ask("connect", "$host|$old") {
            v.svcBusy = true
            v.svcStatus = "Connecting to $host…"
            render()
            Thread({
                val outcome = runCatching { Service.readInfo(Service.fetch(url, secret, "info.json", limit = 16 * 1024, timeout = 15_000), host) }
                v.main.post {
                    v.svcBusy = false
                    outcome.onSuccess { info ->
                        Service.keep(url, secret, info, System.currentTimeMillis())
                        v.dropServiceData()
                        v.svcStatus = "Connected to $host."
                        v.svcChange = false
                        v.svcForm = false
                        v.svcAddress = ""
                        svcAddressField.setText("")
                        svcKeyField.setText("")
                        v.refreshSaved()
                    }
                    outcome.onFailure {
                        v.svcStatus = if (it is ServiceFailure || it is Service.Offline) it.message ?: "Not connected." else "Not connected."
                        if (it is ServiceFailure && it.kind == Kind.KEY) svcKeyField.setText("")
                    }
                    v.screen?.let { s -> s.render(); if (outcome.isSuccess) s.showListState() }
                }
            }, "connect").start()
        }
    }

    private fun testService() {
        if (!Service.connected || v.svcBusy) return
        v.svcBusy = true
        v.svcStatus = "Checking ${Service.host}…"
        render()
        Thread({
            val outcome = runCatching { Service.readInfo(Service.request("info.json", limit = 16 * 1024, timeout = 15_000), Service.host) }
            v.main.post {
                v.svcBusy = false
                // A failed test changes nothing that is stored.
                outcome.onSuccess {
                    val at = System.currentTimeMillis()
                    Service.refresh(it, at)
                    v.svcStatus = "Connected. Checked at ${clock(at)}."
                }
                outcome.onFailure { v.svcStatus = it.message ?: "Not connected." }
                v.screen?.let { s -> s.render(); if (outcome.isSuccess) s.showListState() }
            }
        }, "test-service").start()
    }

    /** Remove the address and key after a plain confirmation, not a consent. */
    private fun confirmForget() {
        val host = Service.host
        dialog?.dismiss()
        dialog = AlertDialog.Builder(this)
            .setTitle("Forget this service")
            .setMessage("The address and key of $host are removed from this device. Your saved route stays. To find routes again, connect a service.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Forget") { _, _ -> forget() }
            .show().also { d -> d.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(col("danger")) }
    }

    private fun forget() {
        Service.clear()
        Street.turnOff(this)
        v.dropServiceData()
        v.svcChange = false
        v.svcStatus = v.saved?.let { "Service forgotten. Your saved ${if (it.trip) "trip" else "route"} stays on this device." } ?: "Service forgotten."
        v.refreshSaved()
        render()
        showListState()
    }

    /** Nothing is sent and nothing is asked: the card moves under the status and says what to do. */
    private fun noService() {
        v.planStatus = "Finding routes needs your own service. Connect one below."
        rememberCardMoved()
        render()
    }

    private fun cardMoved() = getSharedPreferences("ui", Context.MODE_PRIVATE).getBoolean("cardMoved", false)

    private fun rememberCardMoved() {
        getSharedPreferences("ui", Context.MODE_PRIVATE).edit().putBoolean("cardMoved", true).apply()
    }

    private lateinit var svcCard: LinearLayout
    private lateinit var svcCardTitle: TextView
    private lateinit var svcCardBody: TextView
    private lateinit var svcCardGo: Button
    private lateinit var svcNotNow: Button
    private lateinit var svcTop: LinearLayout
    private lateinit var svcFooter: LinearLayout
    private lateinit var privacyLine: TextView
    private var shownCard: Any? = null

    private fun buildServiceCard() {
        svcCardTitle = label("Connect your service", 16f, bold = true).apply { isAccessibilityHeading = true; setPadding(0, 0, 0, dp(4)) }
        svcCardBody = label("", 16f)
        svcCardGo = secondary("Connect") { openService(paste = true) }
        svcNotNow = plain("Not now") { rememberCardMoved(); render() }
        svcCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(8))
            background = shape(this@MainActivity, "surface", "outline", 1, 12)
            addView(svcCardTitle)
            addView(svcCardBody)
            addView(LinearLayout(context).apply {
                orientation = if (bigText) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(svcCardGo, if (bigText) LinearLayout.LayoutParams(MATCH, dp(48)) else LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
                addView(svcNotNow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)).apply { if (!bigText) marginStart = dp(12) })
            }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        }
        svcTop = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        svcFooter = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    }

    /** The card heads the plan on a first run, sits in the footer after that, and asks to pair again when the key was refused. */
    private fun renderServiceCard() {
        val refused = Service.connected && Service.refused
        val show = !Service.connected || refused
        val top = show && !refused && !cardMoved() && v.saved == null && !v.savedLost
        val short = landscape && shortHeight
        val lead = "This app finds routes on a service you run, or one run by someone you trust."
        val body = when {
            refused -> "${Service.host} did not accept this device's key. If the key was changed, open the new pairing link."
            short -> lead
            else -> "$lead Search, the map and saved routes work without one."
        }
        val key = listOf(show, top, body, bigText)
        if (shownCard == key) return
        shownCard = key
        (svcCard.parent as? ViewGroup)?.removeView(svcCard)
        if (!show) return
        svcCardTitle.update(if (refused) "Pair again with your service" else "Connect your service")
        svcCardBody.update(body)
        svcCardGo.update(if (refused) "Pair again" else "Connect")
        svcNotNow.visibility = if (top) View.VISIBLE else View.GONE
        (if (top) svcTop else svcFooter).addView(svcCard)
    }

    /** "{host}" when connected, "your service" otherwise: how the privacy text names the service. */
    private fun svc() = if (Service.connected) Service.host else "your service"

    /** The link a phone opens: handled once, then the intent is replaced so it cannot be read again. */
    private fun handleLink(given: Intent?) {
        val data = given?.data ?: return
        if (data.scheme != "evenway" || data.host != "pair") return
        setIntent(Intent())
        val text = if (data.encodedFragment.isNullOrEmpty() && given.hasExtra("key"))
            "evenway://pair#service=" + Uri.encode(given.getStringExtra("service") ?: "") + "&key=" + (given.getStringExtra("key") ?: "")
        else data.toString()
        // Guidance is never interrupted: the link waits until it ends, then asks as usual.
        if (v.view == "guide" && v.session != null) {
            v.pendingLink = text
            return
        }
        v.view = "service"
        v.svcStatus = ""
        render()
        receive(text, typed = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleLink(intent)
    }

    // ---------- Privacy and data ----------
    private lateinit var privacyBody: LinearLayout

    private fun buildPrivacy(): View {
        privacyBody = column()
        fillPrivacy()
        val c = privacyBody
        val back = ImageButton(this).apply {
            val array = theme.obtainStyledAttributes(intArrayOf(android.R.attr.homeAsUpIndicator))
            setImageDrawable(array.getDrawable(0)?.mutate()?.also { it.setTint(col("ink")) })
            array.recycle()
            contentDescription = "Back"
            background = null
            minimumWidth = dp(48)
            minimumHeight = dp(48)
            setOnClickListener { closePrivacy() }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(insets[0], insets[1], insets[2], 0)
            addView(back, LinearLayout.LayoutParams(dp(48), dp(48)).apply { setMargins(dp(8), dp(4), 0, 0) })
            addView(scroll(c, 640), LinearLayout.LayoutParams(MATCH, 0, 1f))
        }
    }

    /** The privacy text, naming the connected service or "your service". Drawn again each time it is opened. */
    private fun fillPrivacy() {
        val c = privacyBody
        val svc = svc()
        c.removeAllViews()
        c.addView(heading("Privacy and data"))
        c.addView(section("What this app never does"))
        c.addView(label("No account, advertising, analytics or tracking. No identifiers that follow you. No cloud voices: directions are spoken only by a voice on this device."))
        c.addView(section("What leaves this device, and when"))
        c.addView(label("You are asked first. Saying no sends nothing."))
        for (line in listOf(
            "A postcode lookup sends only the area letters to $svc.",
            "Finding routes sends your start and destination to $svc. If you set the start with Use my location, that start is your position.",
            "A trip with stops sends one request for each leg, carrying only that leg's two points. Requests from one IP address can be linked, so together they can show the whole trip.",
            "A new route from where you are sends your current position and the destination.",
            "Checking traffic downloads two shared files and sends nothing about your routes.",
            "Searching the full place lists downloads two shared files and sends nothing about your search. They are kept in memory only while the app runs.",
            "Choosing a point on the map sends nothing: the map is drawn on this device from the outline and town names it ships with.",
            "Every request carries your service key and shows $svc your IP address. Whoever runs it can see each request.",
            "Your service key is sent only to your service, with every request. It is not a device ID: every device paired with the service uses the same key.",
            "This app sends nothing to its makers. They run no service for it.",
            "While you follow a route, this app does not send your position, unless you ask for a new route from where you are. Location stops when you arrive or press Stop.",
            "A route or trip you save stays on this device until you delete it. The app leaves it out of device backups.",
            "The service address and key stay on this device until you forget the service, and are left out of device backups.",
        )) c.addView(label("•  $line").apply { setPadding(dp(8), dp(4), 0, dp(4)) })
        c.addView(section("Data"))
        for (line in listOf(
            "Road routes are calculated by your service, with Valhalla, from © OpenStreetMap contributors data, under the Open Database Licence 1.0 (openstreetmap.org/copyright).",
            "Your service lists its own data and dates under Your service.",
            "Town names and postcodes from GeoNames, CC BY 4.0.",
            "Street and place names © OpenStreetMap contributors, under the Open Database Licence 1.0, from Geofabrik's Great Britain and Ireland (including Northern Ireland) extracts dated 12 December 2026. The built-in lists are subsets of the planner's street and place databases.",
            "Contains Royal Mail data © Royal Mail copyright and database right 2022.",
            "Land outline from Natural Earth (public domain).",
            "Welsh traffic reports: Traffic Wales © Crown copyright, Open Government Licence v3.0. Scottish road works: contains Scottish Road Works Register data, Open Government Licence v3.0.",
            "App code is MIT licensed.",
        )) c.addView(label("•  $line").apply { setPadding(dp(8), dp(4), 0, dp(4)) })
    }

    private fun openPrivacy() {
        fillPrivacy()
        v.view = "privacy"
        render()
    }

    private fun closePrivacy() {
        v.view = if (v.hasRoutes) "routes" else "plan"
        render()
    }

    // ---------- Drawing ----------
    private fun setQuietly(field: EditText, value: String) {
        if (field.text.toString() == value) return
        quiet = true
        field.setText(value)
        field.setSelection(value.length)
        quiet = false
    }

    private fun showError(field: EditText, view: TextView, text: String) {
        view.update(text)
        view.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
        decorate(field, text.isNotEmpty())
    }

    /** Draw everything the visit holds. */
    fun render() {
        setQuietly(toField, v.toText)
        setQuietly(fromField, v.fromText)
        if (v.to != null) toResults.removeAllViews()
        if (v.from != null) fromResults.removeAllViews()
        showError(toField, toError, v.toError)
        showError(fromField, fromError, v.fromError)
        driveOptions.visibility = if (v.mode == "drive") View.VISIBLE else View.GONE
        renderStops()
        renderPlanMap()
        // A trip being found shows Cancel in Find routes' place; one route disables it as before.
        val trip = v.finder != null
        find.visibility = if (trip) View.GONE else View.VISIBLE
        cancelButton.visibility = if (trip) View.VISIBLE else View.GONE
        find.isEnabled = !v.finding
        find.update(if (v.finding) "Finding routes…" else "Find routes")
        status.update(v.planStatus)
        routesStatus.update(v.routesStatus)
        renderServiceCard()
        // The street map is offered on Routes only while it is off; MapLibre may reach the network only while browsing.
        routesMap.pill(if (Street.offered() && !Street.on(this)) ::askStreetMap else null)
        Street.connected(!v.following)
        privacyLine.update(
            if (Service.connected) "Routes and other online features come from your service, ${Service.host}, only after you agree. Whoever runs it sees each request and your IP address. No account, ads, analytics or tracking."
            else "No service is connected, so nothing is sent. No account, ads, analytics or tracking.",
        )
        privacyLine.contentDescription = privacyLine.text
        val screen = when {
            v.view == "guide" && v.session != null -> "guide"
            v.view == "routes" && v.hasRoutes -> "routes"
            v.view == "privacy" -> "privacy"
            v.view == "service" -> "service"
            else -> "plan"
        }
        planView.visibility = if (screen == "plan") View.VISIBLE else View.GONE
        routesView.visibility = if (screen == "routes") View.VISIBLE else View.GONE
        guideView.visibility = if (screen == "guide") View.VISIBLE else View.GONE
        privacyView.visibility = if (screen == "privacy") View.VISIBLE else View.GONE
        serviceView.visibility = if (screen == "service") View.VISIBLE else View.GONE
        if (screen == "service") renderService()
        val waiting = v.pendingLink
        if (waiting != null && screen != "guide") {
            v.pendingLink = null
            v.view = "service"
            v.svcStatus = ""
            render()
            receive(waiting, typed = false)
            return
        }
        statusIcons(screen != "guide")
        if (screen == "routes") renderRoutes()
        renderSavedCard()
        renderGuide()
        if (screen != shownScreen) {
            shownScreen = screen
            // Focus moves to the new screen's first element.
            when (screen) {
                "routes" -> routesTo.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED)
                "guide" -> turnText.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED)
            }
        }
    }

    // ---------- Gallery hooks (check builds only) ----------
    /** Type into a field as a person would, so its matches come from the real directory. */
    fun typeInto(which: String) {
        render()
        search(which)
    }

    /** Press Find routes with nothing chosen, to show the inline error. */
    fun findFromGallery() = findRoutes()

    /** The gallery's caption on the map showing, which fixture states set the way a slow or failed load would. */
    fun captionFromGallery(text: String?) {
        if (!Config.GALLERY) return
        if (v.following || v.view == "guide") guideMap.caption(text) else routesMap.caption(text)
    }

    fun showConsentFromGallery(kind: String, arg: String?) = showConsent(kind, arg, yes = {}, no = {})

    fun confirmDeleteFromGallery() = confirmDelete()

    fun confirmForgetFromGallery() = confirmForget()

    fun openPrivacyFromGallery() = openPrivacy()

    /** The key field focused with the keyboard up, as a person typing the key sees the form. */
    fun focusKeyFromGallery() {
        svcKeyField.post {
            svcKeyField.requestFocus()
            (getSystemService(Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).showSoftInput(svcKeyField, 0)
        }
    }

    /** The final walk's consent on the leg open, and Save on the trip, as the buttons would open them. */
    fun finalWalkFromGallery() = checkWalk(NavCore.Stage.WALK)

    fun saveFromGallery() = save()

    fun rerouteFromGallery() = reroute()

    // ---------- Consent ----------
    class Disclosure(val title: String, val lede: String, val facts: List<Pair<String, String>>, val verb: String)

    private fun needsPermission() = !v.locator.permitted()

    private fun disclosure(kind: String, arg: String?): Disclosure = when (kind) {
        "postcode" -> Disclosure(
            "Look up postcode area $arg",
            "Your full postcode is matched on this device, from a list for its area.",
            listOf("Sent to" to Service.host, "What is sent" to "Only the area letters, $arg.", "Whoever runs this service sees" to "Your IP address and the area."),
            "Look up",
        )
        "tiles" -> Disclosure(
            "Show the street map",
            "Map squares come from your service as you look around.",
            listOf(
                "Sent to" to Service.host,
                "What is sent" to "Which map squares to draw: roughly the area you are looking at, and how closely. Nothing else.",
                "Whoever runs this service sees" to "Your IP address and the areas you view. Looking at the same places often can show where you live or go.",
                "While you follow a route" to "The map along the route is fetched in one go when you press Start. That shows ${Service.host} when you set off and which route you chose. Nothing is fetched because of where you are.",
                "On this device" to "Map squares are kept only while the app is open. A saved route keeps its own map until you delete it.",
                "Remembered" to "Until you turn off the street map in Map and alerts.",
            ),
            "Show street map",
        )
        "location" -> Disclosure(
            "Use your location",
            "Your position is read once, to set the start.",
            listOf(
                "Sent to" to "Nowhere now.",
                "Later" to "If you find routes from it, your position is sent as the start of that request.",
                "Positioning" to "Navigate asks only for satellite positioning, not Wi-Fi or mobile-network location. Your phone may still download satellite assistance data.",
            ) + (if (needsPermission()) listOf("Permission" to "Your device asks for permission next.") else emptyList()),
            "Use location",
        )
        "route" -> Disclosure(
            "Find routes online",
            "Routes are calculated on a server.",
            listOf(
                "Sent to" to Service.host,
                "What is sent" to "Your start and destination, how you travel and any roads to avoid. Nothing else.",
                "Whoever runs this service sees" to "Your IP address and these two points. Repeated requests can reveal your movement.",
                "On this device" to "Comparing the routes.",
            ),
            "Find routes",
        )
        // [arg] is the number of requests. Never answered by the route consent, and never answering it.
        "stops" -> Disclosure(
            "Find routes with stops",
            "Each leg of the trip is calculated on a server, one leg at a time.",
            listOf(
                "Sent to" to Service.host,
                "What is sent" to "$arg requests, one for each leg. Each carries only its leg's two points, how you travel and any roads to avoid. Nothing else.",
                "Whoever runs this service sees" to "Your IP address and the points of each request. Requests from one IP address can be linked, so together they can show your whole trip.",
                "On this device" to "Your stay times, and putting the legs together into one trip.",
                "If you cancel" to "Legs already requested have been sent. The rest are not.",
            ),
            "Find routes",
        )
        "follow" -> Disclosure(
            "Follow with your location",
            "Your position guides you turn by turn.",
            listOf(
                "On this device" to "This app does not send your position while you follow the route. Asking for a new route sends it, and you are asked first.",
                "Positioning" to "Navigate asks only for satellite positioning, not Wi-Fi or mobile-network location. Your phone may still download satellite assistance data.",
                "In the background" to "Guidance continues if you switch apps or lock the screen. A notification shows the next turn and a Stop button. Connected watches and apps with notification access can read it. " +
                    "With notifications off, guidance pauses while the app is out of sight.",
                "Stops" to "When you arrive or press Stop, or close the app from recent apps.",
            ) + (if (Street.on(this)) listOf("Street map" to "The map along the route is fetched in one go from ${Service.host} as guidance starts, which shows when you set off and which route you chose. Nothing is fetched because of where you are.") else emptyList()) +
                (if (needsPermission()) listOf("Permission" to "Your device asks for permission next.") else emptyList()),
            "Start guidance",
        )
        // [arg] is "staged" when the journey has walks, so a new route runs to this part's end.
        "reroute" -> Disclosure(
            "New route from here",
            "A new route is calculated on the server.",
            listOf(
                "Sent to" to Service.host,
                "What is sent" to if (arg == "staged") "Your current position and where this part of the journey ends." else "Your current position and the destination.",
                "Whoever runs this service sees" to "Your IP address and where you are now.",
            ) + (if (Street.on(this)) listOf("Also fetched" to "The map along the new route, once.") else emptyList()),
            "Find new route",
        )
        "traffic" -> {
            val wales = trafficSources().any { it.core == NavCore.TrafficSource.WALES }
            val scotland = trafficSources().any { it.core == NavCore.TrafficSource.SCOTLAND }
            Disclosure(
                "Check traffic reports",
                if (wales && scotland) "Two shared files, the same for everyone." else "One shared file, the same for everyone.",
                listOf(
                    "Sent to" to Service.host,
                    "What is sent" to "Nothing about your routes.",
                    "Whoever runs this service sees" to "Your IP address.",
                    "On this device" to when {
                        wales && scotland -> "Matching reports to your routes. Welsh reports expire after 20 minutes, and each Scottish entry when its works end."
                        wales -> "Matching reports to your routes. Welsh reports expire after 20 minutes."
                        else -> "Matching reports to your routes. Each Scottish entry expires when its works end."
                    },
                ),
                "Check reports",
            )
        }
        // [arg] is "{new host}|{old host}", the old one empty when no service is set.
        "connect" -> {
            val host = arg!!.substringBefore("|")
            val old = arg.substringAfter("|", "")
            Disclosure(
                "Connect to $host",
                "Routes you find will be calculated by this service.",
                listOf(
                    "Sent to" to host,
                    "What is sent now" to "One request with your service key, to read what the service offers.",
                    "Whoever runs this service sees" to "Your IP address now. Later, the points of each route you ask for, and when. Choose a service you run, or one run by someone you trust.",
                    "On this device" to "The address and key, until you forget the service. The key is not shown again in full.",
                ) + (if (old.isNotEmpty()) listOf("Replaces" to "Your current service, $old. Questions you answered for it are asked again.") else emptyList()),
                "Connect",
            )
        }
        "lists" -> Disclosure(
            "Download the full place lists",
            "The planner's full street and place lists for Great Britain and Ireland, searched on this device.",
            listOf(
                "Sent to" to Service.host,
                "What is sent" to "Nothing about your search. Two shared files, the same for everyone, 16 MB in all.",
                "Whoever runs this service sees" to "Your IP address.",
                "On this device" to "The lists are kept in memory while the app runs, and never saved.",
            ),
            "Download",
        )
        // [arg] is the straight-line gap in metres, then "|stop:i" for a leg ending at stop i or "|trip" for another leg of a trip.
        "firstWalk", "walk" -> {
            val first = kind == "firstWalk"
            val bits = arg!!.split("|")
            val gap = bits[0].toDouble()
            val stopAt = bits.getOrNull(1)?.takeIf { it.startsWith("stop:") }?.removePrefix("stop:")?.toInt()
            val leg = bits.size > 1
            val end = if (stopAt != null) "stop $stopAt" else "the destination"
            Disclosure(
                if (first) "Check the first walk" else "Check the final walk",
                if (first) "The road route starts about ${distance(gap)} from your start, in a straight line."
                else "The road route ends about ${distance(gap)} from $end, in a straight line.",
                listOf(
                    "Sent to" to Service.host,
                    "What is sent" to if (first) "Your start and where the road route begins, nothing else." else "Where the road route ends and ${if (stopAt != null) "stop $stopAt" else "your destination"}, nothing else.",
                    "Whoever runs this service sees" to "Your IP address and these two points.",
                    "Then" to "A walk that reaches both points is added to this ${if (leg) "leg" else "route"}. Check parking and access.",
                ),
                "Check walk",
            )
        }
        // [arg] is what a save would replace, as a sentence, when something is already saved.
        "save" -> Disclosure(
            "Save for offline use",
            "",
            listOf("Kept on" to "This device, until you delete it.", "Not backed up" to "The app leaves it out of device backups.") +
                (if (arg != null) listOf("Replaces" to arg) else emptyList()) +
                listOf("Not covered" to "A different route still needs a connection."),
            "Save",
        )
        // [arg] is the number of stops, then "|" and what a save would replace, when something is already saved.
        "save-trip" -> Disclosure(
            "Save for offline use",
            "",
            listOf(
                "Kept on" to "This device, until you delete it.",
                "Not backed up" to "The app leaves it out of device backups.",
                "Includes" to "Your start, ${arg!!.substringBefore("|")} stops and destination, the stay times, and the chosen route for each leg.",
            ) + (arg.substringAfter("|", "").takeIf { it.isNotEmpty() }?.let { listOf("Replaces" to it) } ?: emptyList()) +
                listOf("Not covered" to "A different route still needs a connection."),
            "Save",
        )
        else -> error(kind)
    }

    /** The consent dialog: title, lede, labelled facts, then a verb. Public so the gallery can show each. */
    fun showConsent(kind: String, arg: String?, yes: () -> Unit, no: () -> Unit) {
        val d = disclosure(kind, arg)
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(8), dp(24), dp(8))
            if (d.lede.isNotEmpty()) addView(label(d.lede, 16f, colour = "ink"))
            for ((name, value) in d.facts) {
                addView(label(name, 14f, bold = true, colour = "muted").apply { setPadding(0, dp(12), 0, 0) })
                addView(label(value, 16f))
            }
        }
        dialog?.dismiss()
        dialog = AlertDialog.Builder(this)
            .setTitle(d.title)
            .setView(ScrollView(this).apply { addView(body) })
            .setPositiveButton(d.verb) { _, _ -> yes() }
            .setNegativeButton("Not now") { _, _ -> no() }
            .setOnCancelListener { no() }
            .show()
    }

    /**
     * Explain each kind of disclosure before its first use in this visit. A
     * new route is asked about every time, so its answer is never kept.
     */
    private fun ask(kind: String, arg: String? = null, then: () -> Unit) {
        val key = ServiceRules.consentKey(Service.host, kind, if (kind == "postcode") arg else null)
        val everyTime = kind in EVERY_TIME
        if (!everyTime && key in v.allowed) return then()
        showConsent(kind, arg, yes = {
            if (!everyTime) v.allowed.add(key)
            then()
        }, no = { refused(kind) })
    }

    /** Off route, ask for a new route from the last position; never sent unasked. */
    private fun reroute() {
        if (v.rerouteRequest() == null) return
        ask("reroute", if ((v.info?.optJSONArray("stages")?.length() ?: 1) > 1 || (v.info?.optInt("parts", 1) ?: 1) > 1) "staged" else null) {
            // The position may have moved, or aged, while the question was open.
            val req = v.rerouteRequest() ?: return@ask run {
                if (v.following && v.guide.away) { v.guide.status = "Waiting for a fresh position."; renderGuide() }
            }
            v.reroute(req)
        }
    }

    private fun refused(kind: String) {
        when (kind) {
            "postcode" -> v.planStatus = "Postcode not looked up. Try a place, a street or coordinates."
            "route", "stops" -> v.planStatus = "No request sent. Routes need a connection to ${svc()}."
            "follow" -> v.routesStatus = "Location not used. You can still read the directions below."
            "firstWalk", "walk" -> v.routesStatus = "No request sent."
            "traffic" -> v.noteTraffic("Not checked. Routes are compared without reports.")
            "lists" -> v.planStatus = "Full lists not downloaded. The built-in lists stay in use."
            "connect" -> v.svcStatus = "Not connected. Nothing was sent."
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
            wanted += Manifest.permission.POST_NOTIFICATIONS
        }
        if (wanted.isEmpty()) return proceed(kind, v.locator.permitted())
        v.waitingFor = kind
        requestPermissions(wanted.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        // Asked once a process, counted only when answered: a prompt cleared by
        // reopening the app from the launcher comes back with no results.
        if (results.isNotEmpty() && Manifest.permission.POST_NOTIFICATIONS in permissions) v.askedNotifications = true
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
                val journey = v.journey
                if (journey == null && v.record == null) return
                // Next at a stage end opens that stage; Start opens the first (a trip's part, or where Stop left it).
                val stage = v.goStage
                val problem = when {
                    !granted -> "Precise location was not allowed."
                    !available -> "Location is switched off."
                    else -> null
                }
                when {
                    problem != null && stage != null -> v.guide.status = "$problem Allow it to start the next part."
                    problem != null -> v.routesStatus = "$problem You can still read the directions below."
                    else -> v.startGuidance(journey, stage = stage, record = v.record, part = v.goPart)?.let { v.routesStatus = it } ?: fetchCorridor()
                }
            }
        }
        render()
    }

    // ---------- Saved route ----------
    /** Save the chosen route. Asked every time, so the answer is never kept; nothing is written before it. */
    /** What a save would replace, as the consent says it, or null when nothing is saved. */
    private fun savedReplaces() = v.saved?.let {
        if (it.trip) "Your saved trip to ${it.name}, with its ${it.stops} stops" else "Your saved route to ${it.name}"
    }

    private fun saveTrip(t: OpenTrip) {
        val record = v.tripRecord() ?: return run { v.routesStatus = "Not saved: This trip cannot be saved."; render() }
        ask("save-trip", "${t.stops.size}|${savedReplaces() ?: ""}") {
            runCatching { Saved.write(this, record) }
                .onSuccess {
                    v.refreshSaved()
                    v.routesStatus = "Saved on this device. Open it from the start screen, even without a connection."
                }
                .onFailure { v.routesStatus = "Not saved: ${reason(it)}" }
            render()
        }
    }

    private fun save() {
        v.trip?.let { return saveTrip(it) }
        val journey = v.plan?.journey(v.selected, v.planTo) ?: return
        if (runCatching { parsed(journey) }.isFailure) return run { v.routesStatus = "Not saved: This route cannot be saved."; render() }
        ask("save", savedReplaces()) {
            runCatching { Saved.write(this, journey) }
                .onSuccess {
                    v.refreshSaved()
                    v.routesStatus = "Saved on this device. Open it from the start screen, even without a connection."
                }
                .onFailure { v.routesStatus = "Not saved: ${reason(it)}" }
            render()
        }
    }

    private fun openSaved() {
        v.openSaved()
        render()
    }

    private fun confirmDelete() {
        val saved = v.saved ?: return
        dialog?.dismiss()
        val shown = AlertDialog.Builder(this)
            .setTitle(if (saved.trip) "Delete the saved trip?" else "Delete the saved route?")
            .setMessage(if (saved.trip) "The trip to ${saved.name}, with its ${saved.stops} stops, is removed from this device." else "The route to ${saved.name} is removed from this device.")
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Delete") { _, _ ->
                Saved.forget(this)
                v.refreshSaved()
                v.planStatus = if (saved.trip) "Saved trip deleted from this device." else "Saved route deleted from this device."
                render()
            }
            .show()
        shown.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(col("danger"))
        dialog = shown
    }

    /** The saved route on Plan: under the heading, saying it works offline, when offline; else below the status line. */
    private fun renderSavedCard() {
        val saved = v.saved
        val atTop = (v.offline || !Service.connected) && saved != null
        val key = Triple(saved?.savedAt, saved?.name, v.savedLost) to (atTop to Service.connected)
        if (shownSaved == key) return
        shownSaved = key
        savedBox.removeAllViews()
        (savedBox.parent as? ViewGroup)?.removeView(savedBox)
        if (saved == null && !v.savedLost) {
            savedBox.visibility = View.GONE
            return
        }
        savedBox.visibility = View.VISIBLE
        if (atTop) planA.addView(savedBox, 1) else planB.addView(savedBox, planB.indexOfChild(status) + 1)
        if (saved == null) {
            savedBox.addView(label("The saved route could not be read and was removed.", 14f, colour = "muted").apply { setPadding(0, dp(12), 0, dp(4)) })
            return
        }
        val noun = if (saved.trip) "trip" else "route"
        savedBox.addView(label("Saved $noun", 16f, bold = true).apply { isAccessibilityHeading = true; setPadding(0, dp(20), 0, dp(8)) })
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(8))
            background = shape(this@MainActivity, "surface", "outline", 1, 12)
            addView(label(saved.name, 16f, bold = true))
            addView(label(modeNames[saved.mode] + (if (saved.trip) " · ${saved.stops} " + (if (saved.stops == 1) "stop" else "stops") else "") + " · saved " + savedDate(saved.savedAt), 14f, colour = "muted"))
            // Offline at launch the card is at the top, and says so itself: the status line under
            // Find routes is below the fold on a phone once the plan has its stops row.
            if (v.offline) addView(label("You are offline. Your saved $noun works; a new route needs a connection.", 14f).apply { setPadding(0, dp(8), 0, 0) })
            else if (!Service.connected) addView(label("No service is connected. Your saved $noun works; a new $noun needs a service.", 14f).apply { setPadding(0, dp(8), 0, 0) })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(secondary("Open") { openSaved() }.also { it.contentDescription = "Open saved $noun to ${saved.name}" }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
                addView(View(context), LinearLayout.LayoutParams(0, 1, 1f))
                addView(plain("Delete", "danger") { confirmDelete() }.also { it.contentDescription = "Delete saved $noun" }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
            }, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        }
        savedBox.addView(card)
    }

    // ---------- Choosing on the map ----------
    private var picker: android.app.Dialog? = null
    private var pickerMap: PickerMapView? = null
    private var pickerWhich = "to"
    private var pickerTowns: List<TownLabel> = emptyList()

    /** Open the map picker for [which]. The town names are read off the main thread first. */
    private fun pickOnMap(which: String) {
        val app = applicationContext
        Visit.lookup.execute {
            val towns = runCatching { TownLabels.read(app) }.getOrDefault(emptyList())
            v.main.post { v.screen?.showPicker(which, towns) }
        }
    }

    /**
     * The map picker: the bundled outline and town names, drawn on the device, so
     * moving it sends nothing. [centre] and [across] set the first view (the gallery
     * uses them); [scale] keeps the zoom when the screen turns.
     */
    fun showPicker(which: String, towns: List<TownLabel>, centre: DoubleArray? = null, across: Double? = null, scale: Double = 0.0) {
        val here = v.placeOf(which) ?: v.before(which)
        val map = PickerMapView(this).apply {
            this.towns = towns
            val at = centre ?: here?.let { doubleArrayOf(it.lat, it.lon) }
            if (at != null) {
                lat = at[0]
                lon = at[1]
                startAcross = across ?: 6000.0
            }
            k = scale
            marks = listOfNotNull(v.from?.let { Triple(it.lat, it.lon, "start") }, v.to?.let { Triple(it.lat, it.lon, "end") })
        }
        val readout = live(label("", 14f, colour = "muted"))
        val zoom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            for ((sign, name, factor) in listOf(Triple("+", "Zoom in", 2.0), Triple("\u2212", "Zoom out", 0.5))) {
                addView(styled(Button(context).also { it.text = sign }, "canvas", "outline", "ink", 48).apply {
                    contentDescription = name
                    setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
                    setPadding(0, 0, 0, 0)
                    minWidth = dp(48)
                    minimumWidth = dp(48)
                    background = withFocus(this@MainActivity, shape(this@MainActivity, "canvas", "outline", radiusDp = 12), radiusDp = 12)
                    setOnClickListener { map.zoom(factor) }
                }, LinearLayout.LayoutParams(dp(48), dp(48)).apply { topMargin = dp(8) })
            }
        }
        val frame = FrameLayout(this).apply {
            background = shape(this@MainActivity, "surface", radiusDp = 12)
            clipToOutline = true
            addView(map, FrameLayout.LayoutParams(MATCH, MATCH))
            addView(zoom, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END).apply { setMargins(dp(12), dp(4), dp(12), dp(12)) })
        }
        lateinit var sheet: android.app.Dialog
        val use = primary("Use this point") {
            sheet.dismiss()
            usePoint(which, map.lat, map.lon)
        }
        val cancel = secondary("Cancel") { sheet.dismiss() }
        val settle = Runnable {
            val near = nearWords(map.near)
            val text = String.format(Locale.ROOT, "%.5f, %.5f", map.lat, map.lon) + (if (near.isEmpty()) "" else ". $near") +
                if (map.ready()) "" else ". Zoom in to place the pin. The view is ${map.acrossText()} across."
            readout.update(text)
        }
        map.onMove = {
            use.isEnabled = map.ready()
            use.alpha = if (map.ready()) 1f else 0.55f
            // Spoken once the map settles, not on every frame of a drag.
            map.removeCallbacks(settle)
            map.postDelayed(settle, 250)
        }
        val title = label(when (which) { "to" -> "Choose the destination"; "from" -> "Choose the start"; else -> "Choose stop ${v.stops.indexOfFirst { it.key == which } + 1}" }, 22f, bold = true).apply { isAccessibilityHeading = true }
        val lede = label("Move the map until the pin is on the place. The map is drawn on this device, so moving it sends nothing.", 16f).apply { setPadding(0, dp(4), 0, dp(12)) }
        readout.setPadding(0, dp(8), 0, dp(8))
        val wide = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        val content = LinearLayout(this).apply {
            setBackgroundColor(col("canvas"))
            if (wide) {
                // The map beside the words and buttons, so a turned phone keeps a usable map.
                // The words scroll; the buttons under them stay in view.
                orientation = LinearLayout.HORIZONTAL
                addView(frame, LinearLayout.LayoutParams(0, MATCH, 1f))
                val words = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(title)
                    addView(readout)
                    addView(lede.apply { setPadding(0, dp(8), 0, dp(8)) })
                }
                val side = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(dp(16), 0, 0, 0)
                    addView(ScrollView(context).apply { addView(words) }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                    addView(use, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
                    addView(cancel, LinearLayout.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) })
                }
                addView(side, LinearLayout.LayoutParams(dp(300).coerceAtMost(resources.displayMetrics.widthPixels * 2 / 5), MATCH))
            } else {
                orientation = LinearLayout.VERTICAL
                // The map takes what the words leave, but never less than half the page:
                // with large text the page scrolls instead of squeezing the map. The buttons
                // stay in view under it.
                frame.minimumHeight = resources.displayMetrics.heightPixels / 2
                val column = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(title)
                    addView(lede)
                    addView(frame, LinearLayout.LayoutParams(MATCH, 0, 1f))
                    addView(readout)
                }
                addView(ScrollView(context).apply {
                    isFillViewport = true
                    addView(column, ViewGroup.LayoutParams(MATCH, ViewGroup.LayoutParams.WRAP_CONTENT))
                }, LinearLayout.LayoutParams(MATCH, 0, 1f))
                addView(LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    addView(cancel, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(12) })
                    addView(use, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                })
            }
            setPadding(dp(16), dp(16), dp(16), dp(16))
            setOnApplyWindowInsetsListener { view, given ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val bars = given.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                    view.setPadding(dp(16) + bars.left, dp(16) + bars.top, dp(16) + bars.right, dp(16) + bars.bottom)
                }
                given
            }
        }
        sheet = android.app.Dialog(this, packageManager.getActivityInfo(componentName, 0).themeResource).apply {
            setContentView(content)
            window?.setLayout(MATCH, MATCH)
            if (Build.VERSION.SDK_INT >= 30) window?.setDecorFitsSystemWindows(false)
            setOnDismissListener {
                if (picker === this) {
                    picker = null
                    pickerMap = null
                }
            }
        }
        picker?.let { old ->
            picker = null
            old.dismiss()
        }
        picker = sheet
        pickerMap = map
        pickerWhich = which
        pickerTowns = towns
        sheet.show()
        map.requestFocus()
    }

    /** Lay the open picker out again for a turned screen, keeping its view. */
    private fun turnPicker() {
        val map = pickerMap ?: return
        showPicker(pickerWhich, pickerTowns, doubleArrayOf(map.lat, map.lon), scale = map.k)
    }

    /** Name the chosen point as typed coordinates are named, by the core, then use it. */
    private fun usePoint(which: String, lat: Double, lon: Double) {
        val assets = assets
        val query = JSONObject().put("text", String.format(Locale.ROOT, "%.5f, %.5f", lat, lon)).toString()
        Visit.lookup.execute {
            val hit = runCatching {
                val hits = parsed(directory(assets).search(query)) as JSONArray
                (0 until hits.length()).map { hits.getJSONObject(it) }.firstOrNull { it.optString("kind") == "coordinates" }
            }.getOrNull()
            v.main.post {
                if (hit == null) {
                    v.planStatus = "That point could not be used. Try typing coordinates."
                    v.screen?.render()
                    return@post
                }
                val what = when (which) { "to" -> "Destination"; "from" -> "Start"; else -> "Stop ${v.stops.indexOfFirst { it.key == which } + 1}" }
                v.planStatus = what + " set to the point on the map."
                v.screen?.choose(which, Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon")))
            }
        }
    }

    // ---------- Search ----------
    private fun results(which: String) = when (which) { "to" -> toResults; "from" -> fromResults; else -> stopViews[which]?.results ?: LinearLayout(this) }

    private fun fieldOf(which: String) = when (which) { "to" -> toField; "from" -> fromField; else -> stopViews[which]?.field ?: EditText(this) }

    private fun choose(which: String, place: Place) {
        v.choose(which, place)
        v.setError(which, "")
        results(which).removeAllViews()
        render()
    }

    private fun search(which: String) {
        val input = fieldOf(which)
        val list = results(which)
        val q = input.text.toString().trim()
        list.removeAllViews()
        if (q.length < 2) return
        val area = parsed(NavCore.postcodeArea(q)) as? String
        if (area != null) {
            // A hint, not a button, when there is no service or it does not look postcodes up.
            if (!Service.connected) list.addView(muted("Postcodes are looked up on your service, and none is connected. Try a place, a street or coordinates."))
            else if (!Service.offered("postcodes")) list.addView(muted("Your service does not look up postcodes. Try a place, a street or coordinates."))
            else list.addView(matchRow("Look up postcode ${q.uppercase(Locale.UK)}", "Asks first. Sends only $area.") { lookUpPostcode(which, area, q) })
            return
        }
        val assets = assets
        // The other end, once chosen, ranks nearby matches first. It stays here.
        val query = JSONObject().put("text", q)
        v.before(which)?.let { query.put("near", JSONObject().put("lat", it.lat).put("lon", it.lon)) }
        Visit.lookup.execute {
            val outcome = runCatching { directory(assets).search(query.toString()) }
            v.main.post { v.screen?.showMatches(which, q, outcome) }
        }
    }

    private fun showMatches(which: String, q: String, outcome: Result<String>) {
        val input = fieldOf(which)
        if (input.text.toString().trim() != q || v.placeOf(which) != null) return
        val list = results(which)
        list.removeAllViews()
        outcome.onFailure { status.update(it.message ?: "The place lists could not be loaded.") }
        outcome.onSuccess { text ->
            val hits = parsed(text) as JSONArray
            val ready = v.fullLists == "ready"
            val postcodes = Service.offered("postcodes")
            if (hits.length() == 0) list.addView(muted((if (ready) "Not in the full lists." else "Not in the built-in lists.") + if (postcodes) " Try a town, a postcode or coordinates." else " Try a town or coordinates."))
            var local = false
            var coordinates = false
            for (i in 0 until hits.length()) {
                val hit = hits.getJSONObject(i)
                val name = hit.getString("name")
                local = local || hit.optString("kind") == "place" || hit.optString("kind") == "street"
                coordinates = coordinates || hit.optString("kind") == "coordinates"
                // A landmark with one main entrance routes there, and says so.
                val place = Place(hit.optString("label", name), hit.getDouble("lat"), hit.getDouble("lon"))
                list.addView(matchRow(name, keepUnits(hit.optString("hint", ""))) { choose(which, place) })
            }
            if (local) list.addView(muted("Places © OpenStreetMap contributors"))
            // Coordinates need no list, so the offer stays away from them.
            if (!coordinates && (Service.offered("fullLists") || v.fullLists == "loading" || v.fullLists == "ready")) when (v.fullLists) {
                "loading" -> list.addView(muted("Downloading the full lists…"))
                "ready" -> Unit
                else -> {
                    val failed = v.fullLists == "failed"
                    list.addView(matchRow(
                        if (failed) "Try the full lists again" else "Search the full lists",
                        if (failed) "The download failed. ${v.fullListsError}" else "The planner's full street and place lists. Downloads 16\u00a0MB, after asking.",
                        accent = true,
                    ) { searchFullLists() })
                }
            }
        }
    }

    /** Download the planner's full lists after consent, then search them on the device. */
    private fun searchFullLists() = ask("lists") {
        if (v.fullLists == "loading" || v.fullLists == "ready") return@ask
        v.fullLists = "loading"
        v.fullListsError = ""
        v.planStatus = "Downloading the full lists…"
        render()
        showListState()
        val assets = assets
        // Its own thread, so a route request never waits behind 16 MB.
        Thread({
            val files = runCatching {
                gunzip(Service.request("map/venues.json.gz", limit = 24 shl 20, timeout = 120_000), 48 shl 20) to
                    gunzip(Service.request("map/streets.bin.gz", limit = 24 shl 20, timeout = 120_000), 48 shl 20)
            }
            // Swapped where searches run, so no search meets a released list.
            Visit.lookup.execute {
                val outcome = files.mapCatching { (venues, streets) -> fullDirectory(assets, venues, streets) }
                v.main.post {
                    outcome.onSuccess {
                        v.fullLists = "ready"
                        v.planStatus = "The full lists are ready. Searches stay on this device."
                    }
                    outcome.onFailure {
                        v.fullLists = "failed"
                        v.fullListsError = reason(it)
                        v.planStatus = "The full lists could not be downloaded. ${reason(it)}"
                    }
                    v.screen?.let { it.render(); it.showListState() }
                }
            }
        }, "full-lists").start()
    }

    /** Search both fields again, so each shows the lists' state; a chosen match stays. */
    private fun showListState() {
        for (which in listOf("to", "from") + v.stops.map { it.key }) search(which)
    }

    /** The full lists with the bundled towns. The bundled lists are released first, so only one set is held. */
    private fun fullDirectory(assets: android.content.res.AssetManager, venues: ByteArray, streets: ByteArray) = synchronized(Visit) {
        val towns = gunzip(assets.open("cities.json.gz").use { bounded(it, 8 shl 20, "A place list is too large") }, 16 shl 20)
        v.places?.close()
        v.places = null
        NavCore.directory(towns, venues, streets, true).also { v.places = it }
    }

    private fun muted(text: String) = label(text, 14f, colour = "muted").apply { setPadding(dp(4), dp(12), 0, dp(12)) }

    /** Keep a distance with its unit when a hint wraps: "15 m", "1.8 km". */
    private fun keepUnits(text: String) = text.replace(Regex("(\\d) (k?m)\\b"), "$1\u00a0$2")

    /** The town, landmark and town-centre street lists shipped with the app, indexed on first use. */
    private fun directory(assets: android.content.res.AssetManager): NavCore.Directory = synchronized(Visit) {
        v.places ?: run {
            fun read(name: String) = gunzip(assets.open(name).use { bounded(it, 8 shl 20, "A place list is too large") }, 16 shl 20)
            NavCore.directory(read("cities.json.gz"), read("landmarks.json.gz"), read("centres.bin.gz"))
        }.also { v.places = it }
    }

    private fun lookUpPostcode(which: String, area: String, q: String) = ask("postcode", area) {
        v.lookUpPostcode(which, area, q)
        render()
    }

    private fun useLocation() = ask("location") { withLocation("location") }

    // ---------- Routes ----------
    /** The chosen points, if both are set and the start is not an old position. */
    private fun points(): Pair<Place, Place>? {
        val to = v.to ?: return run { v.toError = "Choose a destination from the list."; render(); toField.requestFocus(); null }
        val from = v.from ?: return run { v.fromError = "Choose a start from the list, or use your location."; render(); fromField.requestFocus(); null }
        if (from.at > 0 && System.currentTimeMillis() - from.at > Config.STALE_START_MS) {
            v.from = null
            v.fromText = ""
            v.planStatus = "Your location from ${clock(from.at)} is out of date. Use your location again, or search for a start."
            render()
            return null
        }
        return from to to
    }

    /** Find a trip with stops: one request for each leg, after a consent of its own kind, asked every time. */
    private fun findTrip() {
        val (from, to) = points() ?: return
        val problem = stopProblem(from.lat to from.lon, v.stops.map { s -> s.place?.let { it.lat to it.lon } })
        if (problem != null) {
            val stop = v.stops[problem.first]
            stop.error = problem.second
            render()
            stopViews[stop.key]?.field?.requestFocus()
            return
        }
        ask("stops", (v.stops.size + 1).toString()) {
            // The start may have aged while the question was open.
            val (f, t) = points() ?: return@ask
            val via = v.stops.mapNotNull { it.place }
            if (via.size != v.stops.size) return@ask
            v.findTrip(listOf(f) + via + listOf(t), v.stops.map { it.stay })
            render()
        }
    }

    private fun findRoutes() {
        if (!Service.connected) return noService()
        if (v.stops.isNotEmpty()) return findTrip()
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
        val k = v.leg
        if (k != null) {
            v.closeLeg()
            returnTo = k
        } else v.closePlan()
        render()
    }

    // ---------- Guidance ----------
    private fun start() {
        // A trip is followed part by part, from the leg open, or where Stop left it, or the first.
        val saved = v.opened?.takeIf { it.trip }
        if (v.trip != null || saved != null) {
            val record = if (saved != null) saved.journey else v.tripRecord()
            if (record == null) return run { v.routesStatus = "This trip could not be followed."; render() }
            val at = v.leg?.let { it to null } ?: v.resume ?: (0 to null)
            v.journey = null
            v.record = record
            v.goPart = at.first
            v.goStage = at.second
            return ask("follow") { withLocation("follow") }
        }
        val journey = v.opened?.journey ?: v.plan?.journey(v.selected, v.planTo) ?: return
        if (runCatching { parsed(journey) }.isFailure) return run { v.routesStatus = "This route cannot be followed."; render() }
        v.journey = journey
        v.record = null
        v.goPart = 0
        v.goStage = null
        ask("follow") { withLocation("follow") }
    }

    /** The Street map pill: the consent first, then the answer, which is kept only when it is yes. */
    private fun askStreetMap() {
        showConsent("tiles", null, yes = {
            Street.turnOn(this)
            v.routesStatus = "Street map on."
            render()
        }, no = {
            v.routesStatus = "Street map off. Nothing was sent."
            render()
        })
    }

    /**
     * Fetch the map along the route being followed, once, in the background; guidance carries on over the route
     * line meanwhile and over it again if the fetch fails. Nothing is retried while following.
     */
    private fun fetchCorridor() {
        if (!Street.on(this) || !v.following) return
        val path = v.info?.optJSONArray("path")?.let { flatten(it) } ?: return
        val run = ++corridorRun
        val app = applicationContext
        val started = System.currentTimeMillis()
        guideMap.postDelayed({
            if (run == corridorRun && !Street.hasCorridor(app)) guideMap.caption("Getting the street map for this route…")
        }, 1000)
        Thread({
            val result = runCatching { Street.fetchCorridor(app, path) { run != corridorRun || !v.following } }.getOrNull()
            runOnUiThread {
                if (run != corridorRun || !v.following) return@runOnUiThread
                val said = when {
                    result == null || result.failed -> "Street map not loaded. Guidance continues on the route line."
                    result.coveredMetres != null -> "Street map covers the first ${distance(result.coveredMetres)} of this route."
                    else -> null
                }
                guideMap.caption(said)
                if (said != null) {
                    guideMap.announceForAccessibility(said)
                    guideMap.postDelayed({ if (run == corridorRun) guideMap.caption(null) }, 6000)
                }
                Street.hook("corridor", org.json.JSONObject().put("failed", result == null || result.failed).put("squares", result?.squares ?: 0)
                    .put("bytes", result?.written ?: 0).put("ms", System.currentTimeMillis() - started))
                guideMap.data = guideMap.data
            }
        }, "corridor").start()
    }

    /** Open the next stage. Location starts again only on this tap, and Android may ask for it again. */
    private fun nextStage() {
        if (v.nextStage == null || (v.journey == null && v.record == null)) return
        v.goStage = v.nextStage
        v.goPart = v.nextPart ?: v.part
        withLocation("follow")
    }

    private fun stop() {
        v.stopByPerson()
        render()
    }

    /** Back during guidance is Stop, never swallowed. Returns whether it was handled. */
    private fun handleBack(): Boolean = when {
        v.view == "guide" && v.session != null -> { stop(); true }
        v.view == "privacy" -> { closePrivacy(); true }
        v.view == "service" -> { closeService(); true }
        v.view == "routes" && v.hasRoutes -> { back(); true }
        else -> false
    }

    @Deprecated("Back handling for Android 12 and earlier; later versions use the back callback")
    override fun onBackPressed() {
        if (!handleBack()) @Suppress("DEPRECATION") super.onBackPressed()
    }

    private companion object {
        const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        /** Disclosures asked about every time, whose answer is never kept. */
        val EVERY_TIME = setOf("reroute", "save", "save-trip", "firstWalk", "walk", "stops", "connect", "forgetService")
    }
}
