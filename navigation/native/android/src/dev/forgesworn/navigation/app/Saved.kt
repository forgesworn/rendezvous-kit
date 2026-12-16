package dev.forgesworn.navigation.app

import android.content.Context
import dev.forgesworn.navigation.NavCore
import java.io.File
import org.json.JSONObject

/**
 * The one saved journey, for guidance without a connection. It is kept in the
 * app's no-backup folder, which Android never backs up or transfers, until it
 * is deleted or replaced. Nothing else about a trip is ever written: a saved
 * trip with stops is the core's own record (version 2), with no progress in it.
 */
object Saved {
    private const val NAME = "saved-journey.json"

    /**
     * A saved journey, or a saved trip with stops when [trip] is set: the core's JSON, its name
     * (the destination's) and mode, the stops it has, and when it was saved.
     */
    class Journey(val journey: String, val name: String, val mode: String, val savedAt: Long, val trip: Boolean = false, val stops: Int = 0)

    private fun file(context: Context) = File(context.noBackupFilesDir, NAME)

    /** Whether a file is there, readable or not, so an unreadable one can be told from none. */
    fun exists(context: Context) = file(context).exists()

    /** The core is the judge of a usable journey, as it is when one is followed; a trip is opened part by part. */
    private fun judge(journey: String): Journey? {
        val info = JSONObject(journey)
        if (info.optInt("version") != 2) {
            NavCore.guide(journey).close()
            return Journey(journey, info.getString("name"), info.getString("mode"), 0)
        }
        val parts = info.getJSONArray("parts")
        parsed(NavCore.savedTripSummary(journey))
        NavCore.guidePart(journey, 0, NavCore.Stage.ROAD).close()
        return Journey(journey, parts.getJSONObject(parts.length() - 1).getString("name"), parts.getJSONObject(0).getString("mode"), 0, true, parts.length() - 1)
    }

    /** The saved journey, or null when there is none or it no longer reads as one. */
    fun read(context: Context): Journey? = runCatching {
        val f = file(context)
        if (!f.isFile) return null
        val held = JSONObject(f.readText())
        val journey = held.getString("journey")
        val now = judge(journey) ?: return null
        Journey(journey, now.name, now.mode, held.getLong("savedAt"), now.trip, now.stops)
    }.getOrNull()

    /** Save [journey], replacing any saved one; written whole or not at all. */
    fun write(context: Context, journey: String, now: Long = System.currentTimeMillis()) {
        judge(journey)
        val f = file(context)
        val next = File(f.parentFile, "$NAME.new")
        next.writeText(JSONObject().put("savedAt", now).put("journey", journey).toString())
        if (!next.renameTo(f)) {
            next.delete()
            error("The route could not be saved on this device.")
        }
    }

    /** Delete the saved journey. */
    fun forget(context: Context) {
        file(context).delete()
    }
}
