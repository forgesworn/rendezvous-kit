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

/**
 * The service this app is connected to: its address, key and what it last said
 * about itself. All of it is set at run time by the person, or once from a test
 * build's seed, and kept in the app's private storage, which Android leaves
 * out of backups. The key is sealed with a key held by the Android Keystore and
 * is never logged, drawn in full or put in a URL. A public build has none.
 */
object Service {
    private const val PREFS = "service"
    private const val ALIAS = "navigation.service.key"

    @Volatile var base: URL? = null
        private set
    @Volatile var key: String? = null
        private set
    /** What the service last said about itself, as [readInfo] kept it; null before the first check. */
    @Volatile var info: JSONObject? = null
        private set
    /** When [info] was read, in milliseconds. */
    @Volatile var checked = 0L
        private set
    private var prefs: android.content.SharedPreferences? = null
    /** The gallery shows fixtures with nothing stored, so a state never survives into the person's own settings. */
    private var injected = false

    val connected: Boolean get() = base != null && key != null
    val host: String get() = base?.let(ServiceRules::hostOf) ?: ""

    /** Plain http to loopback: the check build alone, for its harness. */
    val loopback: Boolean get() = Config.LOOPBACK

    /** Read what is stored. On the first run of a test or check build only, its seed becomes the service, as if paired. */
    @Synchronized fun init(context: Context, seed: Boolean = true) {
        if (prefs != null || injected) return
        val p = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        if (!p.getBoolean("seeded", false)) {
            p.edit().putBoolean("seeded", true).apply()
            if (seed && Config.SEED_SERVICE.isNotEmpty() && Config.SEED_KEY.isNotEmpty())
                runCatching { keep(URL(Config.SEED_SERVICE), Config.SEED_KEY, null, 0L) }
            return
        }
        val address = p.getString("address", null)
        val sealed = p.getString("key", null)
        if (address == null || sealed == null) return
        runCatching {
            base = URL(address)
            key = unseal(sealed)
            info = p.getString("info", null)?.let(::JSONObject)
            checked = p.getLong("checked", 0L)
        }.onFailure { clear() }
    }

    /** Make [url] with [secret] the service, replacing any other, and keep it. */
    @Synchronized fun keep(url: URL, secret: String, details: JSONObject?, at: Long) {
        check(ServiceRules.isKey(secret))
        prefs?.edit()?.putString("address", url.toString())?.putString("key", seal(secret))?.apply {
            if (details != null) putString("info", details.toString()) else remove("info")
            putLong("checked", at)
        }?.apply()
        base = url
        key = secret
        info = details
        checked = at
        refused = false
    }

    /** Record a fresh answer from the service already connected. */
    @Synchronized fun refresh(details: JSONObject, at: Long) {
        prefs?.edit()?.putString("info", details.toString())?.putLong("checked", at)?.apply()
        info = details
        checked = at
    }

    /** Remove the address, key and everything cached from the service, and the Keystore entry. */
    @Synchronized fun clear() {
        base = null
        key = null
        info = null
        checked = 0L
        refused = false
        prefs?.edit()?.remove("address")?.remove("key")?.remove("info")?.remove("checked")?.apply()
        runCatching { java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) }
    }

    /** The gallery's state: fixtures held in memory only, never stored, and never replaced by a seed. */
    @Synchronized fun inject(url: URL?, secret: String?, details: JSONObject?, at: Long = 0L) {
        injected = true
        base = url
        key = secret
        info = details
        checked = at
    }

    private fun sealer(): javax.crypto.SecretKey {
        val store = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? javax.crypto.SecretKey)?.let { return it }
        val generator = javax.crypto.KeyGenerator.getInstance(android.security.keystore.KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            android.security.keystore.KeyGenParameterSpec.Builder(ALIAS, android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun seal(secret: String): String {
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.ENCRYPT_MODE, sealer()) }
        val b64 = { b: ByteArray -> android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP) }
        return b64(cipher.iv) + ":" + b64(cipher.doFinal(secret.toByteArray(Charsets.UTF_8)))
    }

    private fun unseal(sealed: String): String {
        val (iv, data) = sealed.split(":").map { android.util.Base64.decode(it, android.util.Base64.NO_WRAP) }
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.DECRYPT_MODE, sealer(), javax.crypto.spec.GCMParameterSpec(128, iv)) }
        return String(cipher.doFinal(data), Charsets.UTF_8)
    }

    /**
     * The service's information file, kept to what the app reads: the name
     * (plain text, 40 characters), the software version, the dates, the
     * features offered and the credits (12 lines of 200). Anything else is dropped.
     */
    fun readInfo(bytes: ByteArray, host: String): JSONObject {
        val raw = try { JSONObject(String(bytes, Charsets.UTF_8)) } catch (e: Exception) { throw ServiceRules.failure(Kind.NOT_SERVICE, host) }
        if (!raw.has("api")) throw ServiceRules.failure(Kind.NOT_SERVICE, host)
        if (raw.opt("api") != 1) throw ServiceRules.failure(Kind.INCOMPATIBLE, host)
        val offered = raw.optJSONObject("features")
        if (offered?.optBoolean("routes") != true) throw ServiceRules.failure(Kind.NOT_SERVICE, host)
        val plain = { t: String, max: Int -> t.replace(Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069<>]"), " ").replace(Regex("\\s+"), " ").trim().take(max) }
        val out = JSONObject()
        out.put("name", plain(raw.optString("name", ""), 40))
        out.put("version", plain(raw.optJSONObject("software")?.optString("version", "") ?: "", 40))
        raw.optJSONObject("graph")?.optString("date")?.takeIf { it.isNotEmpty() }?.let { out.put("graph", plain(it, 40)) }
        val features = JSONObject()
        features.put("routes", true)
        offered.optJSONObject("postcodes")?.optString("date")?.takeIf { it.isNotEmpty() }?.let { features.put("postcodes", plain(it, 40)) }
        offered.optJSONObject("fullLists")?.optString("date")?.takeIf { it.isNotEmpty() }?.let { features.put("fullLists", plain(it, 40)) }
        offered.optJSONObject("trafficWales")?.optString("updated")?.takeIf { it.isNotEmpty() }?.let { features.put("trafficWales", plain(it, 40)) }
        offered.optJSONObject("trafficScotland")?.optString("updated")?.takeIf { it.isNotEmpty() }?.let { features.put("trafficScotland", plain(it, 40)) }
        // The street map is offered only with the schema the style is made for and bounds to keep requests inside.
        offered.optJSONObject("tiles")?.takeIf { it.optString("schema") == "protomaps-v4" && it.optInt("maxzoom") == 15 && it.optJSONArray("bounds")?.length() == 4 }?.let { t ->
            val tiles = JSONObject().put("schema", "protomaps-v4").put("maxzoom", 15).put("bounds", t.getJSONArray("bounds"))
            t.optString("date").takeIf { it.isNotEmpty() }?.let { tiles.put("date", plain(it, 40)) }
            tiles.put("batch", t.optInt("batch", 128).coerceIn(1, 128))
            t.optJSONObject("mean")?.let { tiles.put("mean", it) }
            features.put("tiles", tiles)
        }
        out.put("features", features)
        val credits = org.json.JSONArray()
        raw.optJSONArray("credits")?.let { list -> for (i in 0 until minOf(list.length(), 12)) credits.put(plain(list.optString(i, ""), 200)) }
        out.put("credits", credits)
        return out
    }

    /** Whether the service offers [feature] as of its last check: routes always, the rest only when it said so. */
    fun offers(feature: String) = info?.optJSONObject("features")?.has(feature) == true

    /** Whether a feature may be used: connected, and either not yet checked or offered when checked. */
    fun offered(feature: String) = connected && (info == null || offers(feature))

    /** Set when the service answered 401 or 403 to the key held; cleared by the next good answer. */
    @Volatile var refused = false

    /** No connection, or the service could not be reached or did not answer. */
    class Offline(message: String) : IOException(message)

    // Disconnects a request that has run past its whole deadline, since the
    // connection's own timeouts apply to each read, not to the response.
    private val deadlines = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "request-deadline").apply { isDaemon = true } }

    /** A bounded response from the connected service. See [fetch]. */
    fun request(path: String, body: String? = null, limit: Int = 4 shl 20, timeout: Int = 20_000, abort: Abort? = null): ByteArray {
        val url = base
        val secret = key
        if (url == null || secret == null) throw ServiceRules.failure(Kind.UNREACHABLE, "No service")
        return fetch(url, secret, path, body, limit, timeout, abort)
    }

    /**
     * A bounded response from the service at [url] with its [secret], within [timeout] in
     * all. The key travels in the Authorization header of this request only. No
     * cookies, no redirects, no cache, and a User-Agent that names no device.
     */
    fun fetch(url: URL, secret: String, path: String, body: String? = null, limit: Int = 4 shl 20, timeout: Int = 20_000, abort: Abort? = null): ByteArray {
        val host = ServiceRules.hostOf(url)
        val target = URL(url, path)
        // The one place a request is made: plain http only to loopback in the check build.
        if (target.protocol != "https" && !(Config.LOOPBACK && target.protocol == "http" && target.host in setOf("127.0.0.1", "localhost"))) throw ServiceRules.failure(Kind.HTTPS)
        val connection = target.openConnection() as HttpURLConnection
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
            connection.setRequestProperty("Authorization", "Bearer $secret")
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
            } catch (e: javax.net.ssl.SSLHandshakeException) {
                throw ServiceRules.failure(Kind.CERTIFICATE, host)
            } catch (e: javax.net.ssl.SSLPeerUnverifiedException) {
                throw ServiceRules.failure(Kind.CERTIFICATE, host)
            } catch (e: IOException) {
                throw Offline(ServiceRules.text(if (e is SocketTimeoutException || expired.get()) Kind.TIMEOUT else Kind.UNREACHABLE, host))
            }
            if (status in 300..399) {
                // The target is read to say where the request would have gone; it is never contacted.
                val to = runCatching { URL(target, connection.getHeaderField("Location")) }.getOrNull()
                val there = to?.let(ServiceRules::hostOf)
                throw if (there != null && there != host) ServiceRules.failure(Kind.REDIRECT_OTHER, host, target = there) else ServiceRules.failure(Kind.REDIRECT, host)
            }
            if (status !in 200..299) {
                val kind = ServiceRules.statusKind(status, path.endsWith("info.json"))
                if (kind == Kind.KEY && url.toString() == base?.toString()) refused = true
                throw ServiceRules.failure(kind, host, status, url.toString())
            }
            if (url.toString() == base?.toString()) refused = false
            if (connection.contentLengthLong > limit) throw IOException("Response too large")
            return connection.inputStream.use { bounded(it, limit, "Response too large") }
        } catch (e: IOException) {
            if (expired.get() && e !is Offline) throw Offline(ServiceRules.text(Kind.TIMEOUT, host))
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
