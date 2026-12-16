package dev.forgesworn.navigation.app

import dev.forgesworn.navigation.NavCore
import org.json.JSONObject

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
        v.mode = "drive"
        v.allowed.clear()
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

        /** A route saved from the fixture plan, as the Save button would, and the plan closed again. */
        fun saved(offline: Boolean = false) {
            plan("routes-2")
            Saved.write(screen, v.plan!!.journey(0, names.getString("to")))
            v.closePlan()
            v.offline = offline
            v.refreshSaved()
        }

        when (state) {
            "plan" -> {}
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
            "consent-save" -> { saved(); plan("routes-2"); screen.showConsentFromGallery("save", v.saved?.name) }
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
            "privacy" -> v.view = "privacy"
            else -> error("Unknown gallery state $state")
        }
        screen.render()
    }
}
