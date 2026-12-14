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
        v.mode = "drive"
        v.allowed.clear()

        fun plan(key: String, to: String = names.getString("to")) {
            val route = data.getJSONObject("routes").getJSONObject(key)
            val made = NavCore.plan(route.getJSONObject("request").toString(), route.getJSONObject("response").toString())
            v.choose("from", Place(names.getString("from"), castle.getDouble("lat"), castle.getDouble("lon")))
            v.choose("to", Place(to, senedd.getDouble("lat"), senedd.getDouble("lon")))
            v.galleryPlan(made, to)
        }

        fun guide(key: String, fixes: String) {
            plan(key)
            val journey = v.plan!!.journey(0, names.getString("to"))
            v.journey = journey
            v.startGuidance(journey, quiet = true)
            val list = data.getJSONObject("fixes").getJSONArray(fixes)
            val now = System.currentTimeMillis()
            for (i in 0 until list.length()) {
                val f = list.getJSONObject(i)
                v.feed(f.getDouble("lat"), f.getDouble("lon"), f.getDouble("accuracy"), (now - (list.length() - 1 - i) * 400L).toDouble())
            }
        }

        when (state) {
            "plan" -> {}
            "plan-matches" -> { v.toText = "Card"; v.fromText = ""; screen.typeInto("to") }
            "plan-error" -> screen.findFromGallery()
            "consent-route" -> screen.showConsentFromGallery("route", null)
            "consent-follow" -> screen.showConsentFromGallery("follow", null)
            "consent-postcode" -> screen.showConsentFromGallery("postcode", "CF")
            "consent-location" -> screen.showConsentFromGallery("location", null)
            "consent-reroute" -> screen.showConsentFromGallery("reroute", null)
            "routes-1" -> plan("routes-1")
            "routes-2" -> plan("routes-2")
            "routes-3" -> plan("routes-3", names.getString("toLong"))
            "guide-waiting" -> guide("routes-2", "waiting")
            "guide-following" -> guide("routes-2", "following")
            "guide-then" -> guide("routes-2", "then")
            "guide-roundabout" -> guide("routes-2", "roundabout")
            "guide-uncertain" -> guide("routes-2", "uncertain")
            "guide-away" -> guide("routes-2", "away")
            "guide-rerouting" -> { guide("routes-2", "away"); v.galleryReroute(null) }
            "guide-rerouted" -> { guide("routes-2", "away"); v.galleryReroute(v.plan!!.journey(1, names.getString("to"))) }
            "guide-arrived" -> guide("routes-2", "arrived")
            "guide-arrived-gap" -> guide("gap", "arrived")
            "privacy" -> v.view = "privacy"
            else -> error("Unknown gallery state $state")
        }
        screen.render()
    }
}
