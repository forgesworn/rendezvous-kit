package dev.forgesworn.navigation.app

import android.content.Context
import dev.forgesworn.navigation.NavCore
import java.io.File
import org.json.JSONObject

/**
 * The one saved journey, for guidance without a connection. It is kept in the
 * app's no-backup folder, which Android never backs up or transfers, until it
 * is deleted or replaced. Nothing else about a trip is ever written.
 */
object Saved {
    private const val NAME = "saved-journey.json"

    /** A saved journey: the core's journey JSON, its name and mode, and when it was saved. */
    class Journey(val journey: String, val name: String, val mode: String, val savedAt: Long)

    private fun file(context: Context) = File(context.noBackupFilesDir, NAME)

    /** Whether a file is there, readable or not, so an unreadable one can be told from none. */
    fun exists(context: Context) = file(context).exists()

    /** The saved journey, or null when there is none or it no longer reads as one. */
    fun read(context: Context): Journey? = runCatching {
        val f = file(context)
        if (!f.isFile) return null
        val held = JSONObject(f.readText())
        val journey = held.getString("journey")
        // The core is the judge of a usable journey, as it is when one is followed.
        NavCore.guide(journey).close()
        val info = JSONObject(journey)
        Journey(journey, info.getString("name"), info.getString("mode"), held.getLong("savedAt"))
    }.getOrNull()

    /** Save [journey], replacing any saved one; written whole or not at all. */
    fun write(context: Context, journey: String, now: Long = System.currentTimeMillis()) {
        NavCore.guide(journey).close()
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
