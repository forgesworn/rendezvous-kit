package dev.forgesworn.navigation.app

import dev.forgesworn.navigation.NavCore
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.cos
import kotlin.math.hypot

/**
 * The debug state gallery. It exists only in check builds (Config.GALLERY),
 * where the check's own build writes the fixture file into the assets.
 * Every state is made by giving fixture bytes to the real core: a route
 * response to NavCore.plan, positions to a NavCore.Guide through the visit.
 * It never touches Locator or the network, and never sets text on a view.
 */
object Gallery {
    fun apply(screen: MainActivity, state: String) {
        val v = Visit
        val data = JSONObject(screen.assets.open("gallery.json").use { String(it.readBytes(), Charsets.UTF_8) })
        val names = data.getJSONObject("names")
        val castle = data.getJSONObject("places").getJSONObject("castle")
        val senedd = data.getJSONObject("places").getJSONObject("senedd")
        val files = data.getJSONObject("traffic")
        // The gallery shows fixtures: a service at an example host, held in memory and never stored.
        val serviceData = data.getJSONObject("service")
        fun serviceInfo(which: String) = Service.readInfo(serviceData.getJSONObject(which).toString().toByteArray(), "nav.example.org")
        fun connectedAs(which: String, host: String = "nav.example.org") =
            Service.inject(java.net.URL("https://$host/rendezvous/"), "fixture-key-do-not-use-00000000000000000000", serviceInfo(which), serviceData.getLong("now"))
        connectedAs("full")
        // A card that was moved or an answer typed in one state is never seen in the next.
        screen.getSharedPreferences("ui", 0).edit().remove("cardMoved").apply()
        v.svcStatus = ""
        v.svcError = ""
        v.svcForm = false
        v.svcChange = false
        v.svcAddress = ""
        v.svcBusy = false
        v.mode = "drive"
        v.allowed.clear()
        // The street map is off in every state that does not turn it on, and no corridor lingers from another.
        Street.turnOff(screen)
        Street.folder(screen).deleteRecursively()
        screen.captionFromGallery(null)
        // Every state starts with no saved route, so one state's card never shows in another.
        Saved.forget(screen)
        v.offline = false
        v.planStatus = ""
        v.refreshSaved()

        fun plan(key: String, to: String = names.getString("to")) {
            val route = data.getJSONObject("routes").getJSONObject(key)
            val made = NavCore.plan(route.getJSONObject("request").toString(), route.getJSONObject("response").toString())
            v.choose("from", Place(names.getString("from"), castle.getDouble("lat"), castle.getDouble("lon")))
            v.choose("to", Place(to, senedd.getDouble("lat"), senedd.getDouble("lon")))
            v.galleryPlan(made, to)
        }

        val answers = data.getJSONObject("answers")
        /** The walks plan with both walks checked, from the router's fixture answers. */
        fun walks() {
            plan("walks")
            v.galleryWalk(NavCore.Stage.WALK, answers.getJSONObject("walk").toString())
            v.galleryWalk(NavCore.Stage.FIRST_WALK, answers.getJSONObject("firstWalk").toString())
        }

        fun guide(key: String, fixes: String, stage: NavCore.Stage? = null) {
            if (key == "walks") walks() else plan(key)
            val journey = v.plan!!.journey(0, names.getString("to"))
            v.journey = journey
            v.startGuidance(journey, quiet = true, stage = stage)
            val list = data.getJSONObject("fixes").getJSONArray(fixes)
            val now = System.currentTimeMillis()
            for (i in 0 until list.length()) {
                val f = list.getJSONObject(i)
                v.feed(f.getDouble("lat"), f.getDouble("lon"), f.getDouble("accuracy"), (now - (list.length() - 1 - i) * 400L).toDouble())
            }
        }

        /** The street map on, with the fixture squares standing in for a corridor, drawn from the device with nothing requested. */
        fun street(withTiles: Boolean = true) {
            Street.turnOn(screen)
            if (withTiles) {
                val files = HashMap<String, ByteArray>()
                fun walk(path: String) {
                    val names = screen.assets.list(path) ?: return
                    if (names.isEmpty()) files[path.removePrefix("tiles/")] = screen.assets.open(path).use { it.readBytes() }
                    else for (n in names) walk("$path/$n")
                }
                walk("tiles")
                Street.place(screen, files)
            }
        }

        /** A route saved from the fixture plan, as the Save button would, and the plan closed again. */
        fun saved(offline: Boolean = false) {
            plan("routes-2")
            Saved.write(screen, v.plan!!.journey(0, names.getString("to")))
            v.closePlan()
            v.offline = offline
            v.refreshSaved()
        }

        // ---------- Trips with stops: bayStops through the real core ----------
        val bay = data.getJSONObject("stops")
        val bayLegs = bay.getJSONArray("legs")
        val bayNames = bay.getJSONArray("names")
        fun at(o: JSONObject) = Pair(o.getDouble("lat"), o.getDouble("lon"))
        val bayPlaces = listOf(bayLegs.getJSONObject(0).getJSONObject("request").getJSONObject("from"), bayLegs.getJSONObject(0).getJSONObject("request").getJSONObject("to"),
            bayLegs.getJSONObject(1).getJSONObject("request").getJSONObject("to"), bayLegs.getJSONObject(2).getJSONObject("request").getJSONObject("to"))
        val bayNameList = listOf(names.getString("from")) + (0 until bayNames.length()).map { bayNames.getString(it) }
        fun placeAt(i: Int, name: String = bayNameList[i]) = Place(name, at(bayPlaces[i]).first, at(bayPlaces[i]).second)
        val stays = bay.getJSONArray("stays").let { a -> (0 until a.length()).map { a.getInt(it) } }

        /** Plan: start, the stops (stay 20 for the first) and the destination, chosen as the traveller would. */
        fun planStops(count: Int = 2) {
            v.choose("from", placeAt(0))
            v.choose("to", placeAt(3))
            v.stops.clear()
            for (i in 0 until count) {
                val stop = v.addStop()!!
                v.choose(stop.key, placeAt(1 + i % 2))
                stop.stay = if (i == 0) 20 else 0
            }
        }

        fun stopsTraffic() {
            val files = bay.getJSONObject("traffic")
            v.galleryTraffic(files.getJSONObject("wales").toString(), files.getJSONObject("scotland").toString(), files.getLong("now"))
        }

        /** The found trip: [count] legs from the fixture answers, with leg 1's walks checked unless [walks] is false. */
        fun tripOf(count: Int = 3, walks: Boolean = true, end: Place? = null, stay: List<Int> = stays) {
            val core = NavCore.trip()
            val plans = ArrayList<NavCore.Plan>()
            val reqs = ArrayList<JSONObject>()
            for (k in 0 until count) {
                val leg = bayLegs.getJSONObject(k)
                val made = NavCore.plan(leg.getJSONObject("request").toString(), leg.getJSONObject("response").toString())
                if (k == 0 && walks) {
                    made.walk(0, NavCore.Stage.WALK, leg.getJSONObject("walk").toString())
                    made.walk(0, NavCore.Stage.FIRST_WALK, leg.getJSONObject("firstWalk").toString())
                }
                core.set(k, made, 0)
                plans += made
                reqs += leg.getJSONObject("request")
            }
            val via = (1 until count).map { placeAt(it) }
            val last = end ?: placeAt(count)
            v.choose("from", placeAt(0))
            v.choose("to", last)
            v.openTrip(core, plans, reqs, placeAt(0), last, via, stay.take(count - 1), "drive")
        }

        /** Points along a path every [step] metres, for feeding the guidance as a person driving it would. */
        fun along(path: JSONArray, step: Double = 30.0): List<Pair<Double, Double>> {
            val out = ArrayList<Pair<Double, Double>>()
            for (i in 0 until path.length() - 1) {
                val a = path.getJSONArray(i)
                val b = path.getJSONArray(i + 1)
                val dLat = (b.getDouble(0) - a.getDouble(0)) * 111_000
                val dLon = (b.getDouble(1) - a.getDouble(1)) * 111_000 * cos(Math.toRadians(a.getDouble(0)))
                val n = maxOf(1, (hypot(dLat, dLon) / step).toInt())
                for (j in 0 until n) out += Pair(a.getDouble(0) + (b.getDouble(0) - a.getDouble(0)) * j / n, a.getDouble(1) + (b.getDouble(1) - a.getDouble(1)) * j / n)
            }
            val end = path.getJSONArray(path.length() - 1)
            out += Pair(end.getDouble(0), end.getDouble(1))
            return out
        }

        fun feedAll(points: List<Pair<Double, Double>>, accuracy: Double = 5.0) {
            val now = System.currentTimeMillis()
            for ((i, p) in points.withIndex()) v.feed(p.first, p.second, accuracy, (now - (points.size - 1 - i) * 400L).toDouble())
        }

        /** Guidance on one part of the trip, opened as Start or Next would, then [how] feeds positions. */
        fun followPart(part: Int, stage: NavCore.Stage?, how: String, count: Int = 3, end: Place? = null, stay: List<Int> = stays) {
            tripOf(count, end = end, stay = stay)
            val record = v.tripRecord()!!
            v.startGuidance(null, quiet = true, stage = stage, record = record, part = part)
            val path = v.info!!.getJSONArray("path")
            val track = along(path)
            when (how) {
                "following" -> feedAll(track.take(maxOf(2, track.size / 3)))
                "arrived" -> { feedAll(track); val last = track.last(); feedAll(listOf(last, last, last), 4.0) }
                "away" -> {
                    feedAll(track.take(maxOf(2, track.size / 3)))
                    val p = track[maxOf(1, track.size / 3)]
                    feedAll((0 until 6).map { Pair(p.first, p.second + (250 + it * 10) / 69_000.0) })
                }
            }
        }

        /** Each leg's answers in turn through the request seam, never the network. */
        fun finding(how: String) {
            planStops()
            var asked = 0
            v.sender = { _, abort ->
                val k = asked++
                when {
                    k == 0 -> bayLegs.getJSONObject(0).getJSONObject("response").toString().toByteArray()
                    how == "failed" -> throw IOException("Service unavailable (${bay.getJSONObject("errors").getJSONObject("noPath").getInt("status")})")
                    else -> { abort.await(); throw IOException("cancelled") }
                }
            }
            if (how == "cancelled") v.main.postDelayed({ v.cancelFinding() }, 1000)
            v.findTrip(listOf(placeAt(0)) + v.stops.mapNotNull { it.place } + listOf(placeAt(3)), v.stops.map { it.stay })
        }

        when (state) {
            "plan" -> {}
            "plan-stops" -> planStops()
            "plan-stops-full" -> planStops(4)
            "plan-stops-error" -> {
                planStops(2)
                v.stops[1].place = null
                v.stops[1].text = ""
                screen.findFromGallery()
            }
            "consent-stops" -> { planStops(); screen.showConsentFromGallery("stops", "3") }
            "plan-stops-finding" -> finding("finding")
            "plan-stops-failed" -> finding("failed")
            "plan-stops-cancelled" -> finding("cancelled")
            "routes-stops" -> tripOf()
            // One check for the whole trip, from the trip's own two shared files; the leg view lists its chosen option's reports.
            "routes-stops-traffic" -> { tripOf(); stopsTraffic() }
            "routes-stops-traffic-leg" -> { tripOf(); stopsTraffic(); v.openLeg(0) }
            "routes-stops-leg" -> { tripOf(); v.openLeg(1) }
            "routes-stops-leg-walk" -> { tripOf(walks = false); v.openLeg(1) }
            "consent-walk-stop" -> { tripOf(walks = false); v.openLeg(1); screen.render(); screen.finalWalkFromGallery() }
            "routes-stops-stopped" -> { followPart(1, NavCore.Stage.ROAD, "following"); v.stopByPerson() }
            "consent-save-stops" -> { saved(); tripOf(); screen.render(); screen.saveFromGallery() }
            "plan-saved-stops", "routes-saved-stops", "delete-confirm-stops" -> {
                tripOf()
                Saved.write(screen, v.tripRecord()!!)
                v.closePlan()
                v.refreshSaved()
                if (state == "routes-saved-stops") v.openSaved()
                if (state == "delete-confirm-stops") screen.confirmDeleteFromGallery()
            }
            "guide-stop-leg" -> followPart(0, NavCore.Stage.WALK, "following", count = 2)
            "guide-stop-end" -> followPart(0, NavCore.Stage.WALK, "arrived")
            "guide-stop-end-gap" -> followPart(1, NavCore.Stage.ROAD, "arrived")
            "guide-stop-end-gap-long" -> followPart(1, NavCore.Stage.ROAD, "arrived", end = placeAt(3, names.getString("toLong")), stay = listOf(20, 20))
            "guide-trip-arrived" -> followPart(2, NavCore.Stage.ROAD, "arrived")
            "consent-reroute-stop" -> { followPart(1, NavCore.Stage.ROAD, "away"); screen.rerouteFromGallery() }
            "plan-matches" -> { v.toText = "Card"; v.fromText = ""; screen.typeInto("to") }
            // Landmarks from the built-in lists, ranked near the chosen start, with their credit.
            "plan-places" -> {
                v.choose("from", Place(names.getString("from"), castle.getDouble("lat"), castle.getDouble("lon")))
                v.toText = "Cardiff C"
                screen.typeInto("to")
            }
            "plan-error" -> screen.findFromGallery()
            "consent-route" -> screen.showConsentFromGallery("route", null)
            "consent-follow" -> screen.showConsentFromGallery("follow", null)
            "consent-postcode" -> screen.showConsentFromGallery("postcode", "CF")
            "consent-location" -> screen.showConsentFromGallery("location", null)
            "consent-reroute" -> screen.showConsentFromGallery("reroute", null)
            "consent-walk" -> { plan("walks"); screen.showConsentFromGallery("walk", "127") }
            "plan-saved" -> saved()
            "plan-offline-saved" -> saved(offline = true)
            "consent-save" -> { saved(); plan("routes-2"); screen.render(); screen.saveFromGallery() }
            "routes-saved" -> { saved(); v.openSaved() }
            "delete-confirm" -> { saved(); screen.confirmDeleteFromGallery() }
            "consent-traffic" -> { plan("routes-2"); screen.showConsentFromGallery("traffic", null) }
            // The map picker: the whole country first, then aimed at the castle, close enough to use.
            "picker-wide" -> screen.showPicker("to", TownLabels.read(screen))
            "picker-ready" -> {
                v.choose("from", Place(names.getString("from"), castle.getDouble("lat"), castle.getDouble("lon")))
                screen.showPicker("to", TownLabels.read(screen), doubleArrayOf(senedd.getDouble("lat"), senedd.getDouble("lon")), 2500.0)
            }
            "consent-lists" -> { v.toText = "Wales Millennium Centre"; screen.typeInto("to"); screen.showConsentFromGallery("lists", null) }
            "routes-traffic" -> { plan("routes-2"); v.galleryTraffic(files.getJSONObject("wales").toString(), files.getJSONObject("scotland").toString(), files.getLong("now")) }
            // Judged once inside the Welsh reports' lifetime, then again past it, as the device would.
            "routes-traffic-stale" -> {
                plan("routes-2")
                v.galleryTraffic(files.getJSONObject("wales").toString(), files.getJSONObject("scotland").toString(), files.getLong("now"))
                v.galleryLater(files.getLong("now") + 21 * 60_000L)
            }
            "routes-street-map" -> { street(); plan("routes-2") }
            "routes-fallback" -> { connectedAs("full"); plan("routes-2") }
            "routes-loading" -> { street(withTiles = false); plan("routes-2"); screen.captionFromGallery("Loading the street map\u2026") }
            "guide-street-map" -> { street(); guide("routes-2", "following") }
            "guide-fallback" -> guide("routes-2", "following")
            "guide-map-failed" -> { street(withTiles = false); guide("routes-2", "following"); screen.captionFromGallery("Street map not loaded. Guidance continues on the route line.") }
            "guide-map-heading-up" -> { street(); Street.setHeadingUp(screen, true); guide("routes-2", "following") }
            "guide-map-north-up" -> { street(); Street.setHeadingUp(screen, false); guide("routes-2", "following") }
            "consent-tiles" -> screen.showConsentFromGallery("tiles", null)
            "routes-1" -> plan("routes-1")
            "routes-2" -> plan("routes-2")
            "routes-3" -> plan("routes-3", names.getString("toLong"))
            "routes-gap" -> plan("gap")
            "routes-walks" -> walks()
            "guide-waiting" -> guide("routes-2", "waiting")
            "guide-following" -> guide("routes-2", "following")
            "guide-then" -> guide("routes-2", "then")
            "guide-roundabout" -> guide("routes-2", "roundabout")
            "guide-lanes" -> guide("lanes", "lanes")
            "guide-uncertain" -> guide("routes-2", "uncertain")
            "guide-away" -> guide("routes-2", "away")
            "guide-rerouting" -> { guide("routes-2", "away"); v.galleryReroute(null) }
            "guide-rerouted" -> { guide("routes-2", "away"); v.galleryReroute(answers.getJSONObject("rerouted").toString()) }
            "guide-arrived" -> guide("routes-2", "arrived")
            "guide-arrived-gap" -> guide("gap", "arrived")
            "guide-first-walk-end" -> guide("walks", "firstWalkEnd")
            "guide-road-end" -> guide("walks", "arrived", NavCore.Stage.ROAD)
            "privacy" -> screen.openPrivacyFromGallery()
            "privacy-no-service" -> { Service.inject(null, null, null); screen.openPrivacyFromGallery() }
            "plan-no-service" -> Service.inject(null, null, null)
            "plan-no-service-moved" -> { Service.inject(null, null, null); screen.getSharedPreferences("ui", 0).edit().putBoolean("cardMoved", true).apply() }
            "routes-saved-no-service" -> { saved(); v.openSaved(); Service.inject(null, null, null) }
            "guide-away-no-service" -> { Service.inject(null, null, null); guide("routes-2", "away") }
            "routes-traffic-wales" -> { connectedAs("partial"); plan("routes-2") }
            "service-form-keyboard" -> { Service.inject(null, null, null); v.svcForm = true; screen.openService(); screen.focusKeyFromGallery() }
            "plan-no-service-find" -> { Service.inject(null, null, null); screen.findFromGallery() }
            "plan-no-service-saved" -> { saved(); Service.inject(null, null, null); v.refreshSaved() }
            "plan-no-service-postcode" -> { Service.inject(null, null, null); v.toText = "CF10 3NQ"; screen.typeInto("to") }
            "plan-postcode-not-offered" -> { connectedAs("partial"); v.toText = "CF10 3NQ"; screen.typeInto("to") }
            "plan-key-refused" -> { Service.refused = true }
            "service-none" -> { Service.inject(null, null, null); screen.openService() }
            "service-form" -> { Service.inject(null, null, null); v.svcForm = true; screen.openService() }
            "service-form-error" -> { Service.inject(null, null, null); v.svcForm = true; screen.openService(); v.svcError = "This key is not complete. Paste it again, or open the pairing link." }
            "service-form-address" -> { Service.inject(null, null, null); v.svcForm = true; screen.openService(); v.svcError = "This app connects only over HTTPS. Use an address that starts with https://." ; v.svcAddress = "http://nav.example.org/rendezvous/" }
            "service-clipboard" -> { Service.inject(null, null, null); screen.openService(); v.svcStatus = "The clipboard has no pairing link. Copy it from your service's setup, or enter the address and key." }
            "service-connected" -> screen.openService()
            "service-partial" -> { connectedAs("partial"); screen.openService() }
            "service-stale" -> { connectedAs("stale"); screen.openService() }
            "service-long" -> { connectedAs("long", "navigation-service.home-lab.example.org"); screen.openService() }
            "service-tested" -> { screen.openService(); v.svcStatus = "Connected. Checked at 14:05." }
            "service-test-failed" -> { screen.openService(); v.svcStatus = "nav.example.org did not accept this key. If the key was changed, open the new pairing link." }
            "service-change" -> { v.svcChange = true; screen.openService() }
            "forget-confirm" -> { screen.openService(); screen.confirmForgetFromGallery() }
            "consent-connect" -> { Service.inject(null, null, null); screen.showConsentFromGallery("connect", "nav.example.org|") }
            "consent-connect-replace" -> screen.showConsentFromGallery("connect", "nav.example.org|navigation-service.home-lab.example.org")
            "consent-traffic-wales" -> { connectedAs("partial"); plan("routes-2"); screen.showConsentFromGallery("traffic", null) }
            "routes-no-traffic" -> { Service.inject(Service.base, Service.key, serviceInfo("none"), 0L); plan("routes-2") }
            else -> error("Unknown gallery state $state")
        }
        screen.render()
    }
}
