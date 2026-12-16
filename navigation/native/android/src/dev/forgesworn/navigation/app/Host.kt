package dev.forgesworn.navigation.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.GZIPInputStream
import org.json.JSONObject
import org.json.JSONTokener

// Platform services for the Android host, as web/host.js is for the web:
// the chosen service, device location and on-device voices. Nothing here
// keeps a position, a search or a route history.

/** The routing and data service, fixed when the app is built. */
object Service {
    val base: URL = checked(Config.SERVICE)
    val host: String get() = base.host + if (base.port > 0) ":" + base.port else ""

    fun checked(value: String): URL {
        val url = URL(value)
        val local = url.protocol == "http" && url.host in setOf("localhost", "127.0.0.1")
        require((url.protocol == "https" || local) && url.userInfo == null && url.query == null && url.ref == null) {
            "Use an HTTPS service without credentials."
        }
        return url
    }

    /** No connection, or the service could not be reached or did not answer. */
    class Offline(message: String) : IOException(message)

    // Disconnects a request that has run past its whole deadline, since the
    // connection's own timeouts apply to each read, not to the response.
    private val deadlines = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "request-deadline").apply { isDaemon = true } }

    /**
     * A bounded response from the service, within [timeout] in all. No
     * cookies, no redirects, no cache, and a User-Agent that names no device.
     */
    fun request(path: String, body: String? = null, limit: Int = 4 shl 20, timeout: Int = 20_000, abort: Abort? = null): ByteArray {
        val connection = URL(base, path).openConnection() as HttpURLConnection
        abort?.attach { connection.disconnect() }
        val expired = AtomicBoolean(false)
        val deadline = deadlines.schedule({
            expired.set(true)
            connection.disconnect()
        }, timeout.toLong(), TimeUnit.MILLISECONDS)
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = timeout
            connection.readTimeout = timeout
            connection.setRequestProperty("User-Agent", "Navigate")
            val status = try {
                if (body != null) {
                    val bytes = body.toByteArray(Charsets.UTF_8)
                    connection.requestMethod = "POST"
                    connection.doOutput = true
                    connection.setRequestProperty("Content-Type", "application/json")
                    connection.setFixedLengthStreamingMode(bytes.size)
                    connection.outputStream.use { it.write(bytes) }
                }
                connection.responseCode
            } catch (e: IOException) {
                throw Offline(if (e is SocketTimeoutException || expired.get()) "The service did not answer in time." else "The service cannot be reached.")
            }
            if (status !in 200..299) throw IOException(if (status == 429) "The service is busy. Try again in a minute." else "Service unavailable ($status).")
            if (connection.contentLengthLong > limit) throw IOException("Response too large")
            return connection.inputStream.use { bounded(it, limit, "Response too large") }
        } catch (e: IOException) {
            if (expired.get() && e !is Offline) throw Offline("The service did not answer in time.")
            throw e
        } finally {
            deadline.cancel(false)
            connection.disconnect()
        }
    }
}

/**
 * A request the person can cancel: [cancel] disconnects the call in flight, and
 * [await] lets a stand-in for the network wait for it, as the gallery's does.
 */
class Abort {
    @Volatile var cancelled = false
        private set
    private var onCancel: (() -> Unit)? = null
    private val done = java.util.concurrent.CountDownLatch(1)

    @Synchronized fun attach(action: () -> Unit) {
        onCancel = action
        if (cancelled) action()
    }

    @Synchronized fun cancel() {
        cancelled = true
        onCancel?.invoke()
        done.countDown()
    }

    /** Blocks until cancelled. */
    fun await() = done.await()
}

/** Undo gzip when a static host serves the stored file as-is, within `limit` bytes. */
fun gunzip(bytes: ByteArray, limit: Int = 32 shl 20): ByteArray =
    if (bytes.size < 2 || bytes[0] != 0x1f.toByte() || bytes[1] != 0x8b.toByte()) bytes
    else GZIPInputStream(bytes.inputStream()).use { bounded(it, limit, "Unpacked data too large") }

fun bounded(input: InputStream, limit: Int, message: String): ByteArray {
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val n = input.read(buffer)
        if (n < 0) return out.toByteArray()
        if (out.size() + n > limit) throw IOException(message)
        out.write(buffer, 0, n)
    }
}

/** Parse the core's JSON, turning its `{"error": ...}` into an exception, as web/core.js does. */
fun parsed(text: String): Any {
    val value = JSONTokener(text).nextValue()
    if (value is JSONObject && value.opt("error") is String) throw IllegalStateException(value.getString("error"))
    return value
}

/** A failed core constructor's message, from the JSON NavCore throws. */
fun reason(e: Throwable): String =
    runCatching { JSONObject(e.message ?: "").getString("error") }.getOrNull() ?: e.message ?: "Unknown error"

/**
 * Satellite positioning only. Network location would send nearby Wi-Fi and
 * cell details to a location service, so it is never used. Fixes go straight
 * to the caller and are not stored.
 */
class Locator(private val context: Context) {
    private val manager = context.getSystemService(LocationManager::class.java)
    private var listener: LocationListener? = null
    private val main = Handler(Looper.getMainLooper())
    private var timeout: Runnable? = null

    fun permitted() = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    val available: Boolean get() = manager?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true

    val watching: Boolean get() = listener != null

    /**
     * Follow the position until [stop], replacing any earlier watch or pending
     * [once]. Returns false if location cannot start. A fix's time is this
     * device's clock less the fix's age, since satellite time can differ from
     * a clock set by hand.
     */
    @SuppressLint("MissingPermission")
    fun watch(onFix: (lat: Double, lon: Double, accuracy: Double, time: Double) -> Unit): Boolean {
        stop()
        if (!permitted() || !available) return false
        // Every method implemented: before Android 11 they have no defaults.
        val l = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                if (listener !== this) return
                val age = (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000
                onFix(location.latitude, location.longitude, if (location.hasAccuracy()) location.accuracy.toDouble() else 100.0, (System.currentTimeMillis() - age).toDouble())
            }
            @Deprecated("Required before Android 11")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
        }
        listener = l
        manager!!.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, l, Looper.getMainLooper())
        return true
    }

    /**
     * One fix for choosing a start, then stop; null after [wait] without one.
     * A later [watch] or [stop] ends it, and it then never answers.
     */
    fun once(wait: Long = 20_000, done: (lat: Double, lon: Double, ok: Boolean) -> Unit) {
        val started = watch { lat, lon, _, time ->
            if (kotlin.math.abs(System.currentTimeMillis() - time) > 30_000) return@watch
            stop()
            done(lat, lon, true)
        }
        if (!started) return done(0.0, 0.0, false)
        val expire = Runnable {
            stop()
            done(0.0, 0.0, false)
        }
        timeout = expire
        main.postDelayed(expire, wait)
    }

    fun stop() {
        timeout?.let { main.removeCallbacks(it) }
        timeout = null
        listener?.let { manager?.removeUpdates(it) }
        listener = null
    }
}

/**
 * Speak with on-device voices only. A voice that needs a connection would
 * send each instruction to a speech service, so it is never chosen, and
 * nothing is spoken if the engine will not keep the chosen voice. Other audio
 * is lowered only while a direction is spoken.
 */
class Voice(context: Context, ready: (Boolean) -> Unit) {
    private var tts: TextToSpeech? = null
    private var voice: android.speech.tts.Voice? = null
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focus: Any? = if (Build.VERSION.SDK_INT >= 26)
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build() else null

    init {
        tts = TextToSpeech(context.applicationContext) { status ->
            val engine = tts
            voice = if (status == TextToSpeech.SUCCESS && engine != null) pick(engine)?.takeIf { engine.setVoice(it) == TextToSpeech.SUCCESS } else null
            engine?.setAudioAttributes(attributes)
            engine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) = finished(id)
                @Deprecated("Required by the interface")
                override fun onError(id: String?) = finished(id)
                override fun onStop(id: String?, interrupted: Boolean) = finished(id)
            })
            ready(voice != null)
        }
    }

    // English voices installed on this device; prompts are English. British first.
    private fun pick(engine: TextToSpeech) = runCatching { engine.voices }.getOrNull().orEmpty()
        .filter { !it.isNetworkConnectionRequired && it.locale.language == "en" && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features }
        .sortedByDescending { it.locale.country == "GB" }
        .firstOrNull()

    val usable: Boolean get() = voice != null

    fun say(text: String) {
        val engine = tts ?: return
        val v = voice ?: return
        // Speak only with the chosen on-device voice; the engine's default could need a connection.
        if (engine.setVoice(v) != TextToSpeech.SUCCESS || engine.voice?.isNetworkConnectionRequired != false) return
        if (Build.VERSION.SDK_INT >= 26) audio?.requestAudioFocus(focus as AudioFocusRequest)
        latest = "prompt-" + (++spoken)
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, latest)
    }

    private var spoken = 0
    @Volatile private var latest = ""

    /** A prompt cut short by the next one must not hand focus back while the next is speaking. */
    private fun finished(id: String?) {
        if (id == latest) release()
    }

    private fun release() {
        if (Build.VERSION.SDK_INT >= 26) audio?.abandonAudioFocusRequest(focus as AudioFocusRequest)
    }

    fun stop() {
        tts?.stop()
        release()
    }

    fun close() {
        stop()
        tts?.shutdown()
        tts = null
        voice = null
    }
}
