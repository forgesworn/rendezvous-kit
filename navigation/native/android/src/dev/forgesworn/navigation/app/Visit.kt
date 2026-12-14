package dev.forgesworn.navigation.app

import android.content.Context
import android.os.Handler
import android.os.Looper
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

// The visit's state and the guidance. MainActivity only draws it.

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

    /**
     * A new visit after a long absence: consent is asked again, a location
     * start is dropped, and guidance ends rather than taking location again.
     */
    fun expire() {
        allowed.clear()
        if ((from?.at ?: 0) > 0) {
            from = null
            fromText = ""
        }
        if (session != null) {
            stopGuidance()
            view = if (plan != null) "routes" else "plan"
            routesStatus = "Guidance ended after a long time away. Start again when you are ready."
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
