package dev.forgesworn.navigation.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Keeps guidance running with the screen locked or another app in front.
 * Android lets an app use location in the background only from a foreground
 * service started while it is visible, and shows that service's notification
 * throughout: here it carries the next turn and a Stop action. The service
 * holds nothing of its own; the guidance stays in [Visit].
 */
class GuidanceService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            STOP -> {
                Visit.stopFromOutside(this, "Guidance stopped. Location is off.")
                if (!foreground) stopSelf(startId)
                return START_NOT_STICKY
            }
            // Swiped away (Android 14 and later allow it): location is still
            // running, so the notification and its Stop come straight back.
            SHOW -> {
                if (foreground && wanted) getSystemService(NotificationManager::class.java).notify(ID, notification(this))
                else if (!foreground) stopSelf(startId)
                return START_NOT_STICKY
            }
        }
        // Android requires this promptly after every start, even one that was
        // cancelled while the service was starting; then it may stop.
        val note = notification(this)
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        else startForeground(ID, note)
        foreground = true
        if (!wanted) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        foreground = false
        super.onDestroy()
    }

    /** Swiping the app away ends guidance. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        Visit.stopFromOutside(this, "Guidance stopped. Location is off.")
    }

    companion object {
        private const val ID = 1
        private const val CHANNEL = "guidance"
        private const val STOP = "dev.forgesworn.navigation.STOP"
        private const val SHOW = "dev.forgesworn.navigation.SHOW"
        private val handler = android.os.Handler(android.os.Looper.getMainLooper())
        private var later: Runnable? = null
        private var shown = ""
        /** Whether guidance wants the service; it may still be starting. */
        private var wanted = false
        /** Whether the service has shown its notification and may be stopped. */
        private var foreground = false

        /** Whether the guidance notification can be shown: allowed, and its channel not turned off. */
        fun allowed(context: Context): Boolean {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Guidance", NotificationManager.IMPORTANCE_LOW).apply {
                description = "The next turn while guidance runs in the background."
                setShowBadge(false)
            })
            return manager.areNotificationsEnabled() &&
                manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
        }

        fun start(context: Context) {
            shown = ""
            wanted = true
            context.startForegroundService(Intent(context, GuidanceService::class.java))
        }

        /** Stop now, or as soon as the starting service has shown its notification. */
        fun stop(context: Context) {
            if (!wanted) return
            wanted = false
            shown = ""
            later?.let(handler::removeCallbacks)
            later = null
            if (foreground) {
                foreground = false
                context.stopService(Intent(context, GuidanceService::class.java))
            }
        }

        private var shownAt = 0L

        /**
         * Show the latest turn, only when what it shows changes, and at most
         * once a second; a change inside that second shows when it ends.
         */
        fun update(context: Context) {
            if (!foreground) return
            val text = Visit.guide.let { title(it) + it.turn }
            if (text == shown) return
            val now = android.os.SystemClock.elapsedRealtime()
            if (now - shownAt < 1000) {
                if (later == null) {
                    val app = context.applicationContext
                    later = Runnable { later = null; update(app) }.also { handler.postDelayed(it, 1000 - (now - shownAt)) }
                }
                return
            }
            shown = text
            shownAt = now
            context.getSystemService(NotificationManager::class.java).notify(ID, notification(context))
        }

        private fun title(g: GuideText) = when {
            g.status.startsWith("Position unclear") -> "Position unclear"
            g.status.startsWith("Waiting") || g.status.startsWith("Still waiting") || g.distance.isEmpty() -> "Waiting for your position"
            else -> g.distance
        }

        /** The time line; on the way to a stop it names the stop: "Stop 1 about 15:32". */
        private fun sub(g: GuideText) = Regex("^Arrive at stop (\\d+) about (.*)$").find(g.eta)?.let { "Stop ${it.groupValues[1]} about ${it.groupValues[2]}" } ?: g.eta

        private fun notification(context: Context): Notification {
            val g = Visit.guide
            val open = PendingIntent.getActivity(context, 0,
                Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val stop = PendingIntent.getService(context, 1, Intent(context, GuidanceService::class.java).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            // The build makes no R class, so the icon is looked up by name, in
            // the package that holds the app's own resources.
            val resources = context.resources
            val icon = resources.getIdentifier("notify", "drawable", resources.getResourcePackageName(context.applicationInfo.icon))
                .takeIf { it != 0 } ?: android.R.drawable.ic_menu_directions
            // On a lock screen set to hide sensitive content, only this shows.
            val hidden = Notification.Builder(context, CHANNEL).setSmallIcon(icon)
                .setContentTitle("Guidance is running").setContentText("Unlock to see the next turn.").build()
            return Notification.Builder(context, CHANNEL)
                .setSmallIcon(icon)
                .setColor(0xFF006D8F.toInt())
                .setContentTitle(title(g))
                .setContentText(g.turn)
                .setSubText(sub(g))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_NAVIGATION)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(hidden)
                .setContentIntent(open)
                .addAction(Notification.Action.Builder(null, "Stop", stop).build())
                .setDeleteIntent(PendingIntent.getService(context, 2, Intent(context, GuidanceService::class.java).setAction(SHOW),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
                .build()
        }
    }
}
