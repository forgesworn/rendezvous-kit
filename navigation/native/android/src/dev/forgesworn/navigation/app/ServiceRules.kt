package dev.forgesworn.navigation.app

import java.io.IOException
import java.net.URL

// The service's pure rules, with no Android types so a plain JVM test can run
// them: the key's shape, the typed address, the consent key and the words for
// what can go wrong. They match web/service.js and the core's pairing parser.

/** A class of failure, each with its own words. */
enum class Kind { UNREACHABLE, TIMEOUT, KEY, REDIRECT, REDIRECT_OTHER, NOT_FOUND, NOT_SERVICE, INCOMPATIBLE, BUSY, SERVER, REFUSED, CERTIFICATE, HTTPS, ADDRESS, KEY_SHAPE, LINK }

/** A failure of the service or of what was typed, carrying its class and the words to show. */
class ServiceFailure(val kind: Kind, message: String) : IOException(message)

object ServiceRules {
    const val DEFAULT_PATH = "/rendezvous/"
    private val keyShape = Regex("^[A-Za-z0-9_-]{43}$")

    /** 32 random bytes as 43 base64url characters, and nothing else. */
    fun isKey(text: String) = keyShape.matches(text)

    /** A remembered answer is for one service and one kind of disclosure. */
    fun consentKey(host: String, kind: String, arg: String? = null) = host + "|" + kind + (if (arg == null) "" else ":$arg")

    /** The last four characters of a key, for telling an old key from a new one. */
    fun ending(key: String) = "Ending " + key.takeLast(4)

    fun text(kind: Kind, host: String = "", status: Int = 0, address: String = "", target: String = ""): String = when (kind) {
        Kind.UNREACHABLE -> "$host cannot be reached. Check your connection, and that the service is running."
        Kind.TIMEOUT -> "$host did not answer in time. Try again in a minute."
        Kind.KEY -> "$host did not accept this key. If the key was changed, open the new pairing link."
        Kind.REDIRECT -> "$host answered with a redirect. This app does not follow redirects, so nothing was sent on."
        Kind.REDIRECT_OTHER -> "$host tried to send this request on to $target. This app does not follow redirects, so nothing was sent there."
        Kind.NOT_FOUND -> "No service answers at $address. Check the address, including the part after the name, such as /rendezvous/."
        Kind.NOT_SERVICE -> "$host answered, but not as a navigation service does. Check the address."
        Kind.INCOMPATIBLE -> "$host runs a version of the service this app cannot use. Whoever runs it can update it."
        Kind.BUSY -> "$host is busy. Try again in a minute."
        Kind.SERVER -> "$host had a problem ($status). Try again later."
        Kind.REFUSED -> "$host refused this request ($status)."
        Kind.CERTIFICATE -> "The certificate of $host is not trusted, so nothing was sent. The service needs a certificate from a public authority, such as Let's Encrypt."
        Kind.HTTPS -> "This app connects only over HTTPS. Use an address that starts with https://."
        Kind.ADDRESS -> "Enter the address as setup shows it, such as https://nav.example.org/rendezvous/."
        Kind.KEY_SHAPE -> "This key is not complete. Paste it again, or open the pairing link."
        Kind.LINK -> "This pairing link is not complete. Ask whoever runs the service for a new one."
    }

    fun failure(kind: Kind, host: String = "", status: Int = 0, address: String = "", target: String = "") =
        ServiceFailure(kind, text(kind, host, status, address, target))

    /** The class a response status belongs to. [info] marks the service's own information file. */
    fun statusKind(status: Int, info: Boolean) = when {
        status == 401 || status == 403 -> Kind.KEY
        status == 404 && info -> Kind.NOT_FOUND
        status == 429 -> Kind.BUSY
        status >= 500 -> Kind.SERVER
        else -> Kind.REFUSED
    }

    private fun loopbackHost(host: String) = host == "127.0.0.1" || host == "localhost"

    /**
     * The address a person types, as the service's base URL: https (plain http
     * only for loopback when [loopback] is set), no credentials, query or
     * fragment, a final slash, and the usual path when none is given.
     */
    fun normalise(typed: String, loopback: Boolean): String {
        val text = typed.trim()
        if (text.isEmpty() || text.any { it.isWhitespace() }) throw failure(Kind.ADDRESS)
        val withScheme = if (text.contains("://")) text else "https://$text"
        val url = try { URL(withScheme) } catch (e: IOException) { throw failure(Kind.ADDRESS) }
        if (url.protocol != "https" && url.protocol != "http") throw failure(Kind.ADDRESS)
        if (url.userInfo != null || url.query != null || url.ref != null || url.host.isNullOrEmpty() || withScheme.contains('\\')) throw failure(Kind.ADDRESS)
        if (url.protocol == "http" && !(loopback && loopbackHost(url.host))) throw failure(Kind.HTTPS)
        val host = url.host.lowercase()
        if (!host.matches(Regex("[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*"))) throw failure(Kind.ADDRESS)
        var path = url.path
        if (path.isEmpty() || path == "/") path = DEFAULT_PATH
        if (!path.endsWith("/")) path += "/"
        if (!path.matches(Regex("/([A-Za-z0-9._~-]+/)*")) || path.split('/').any { it == "." || it == ".." }) throw failure(Kind.ADDRESS)
        val port = url.port
        val shown = if (port < 0 || port == url.defaultPort) "" else ":$port"
        return "${url.protocol}://$host$shown$path"
    }

    /** `host[:port]` of a base URL, as consents and statuses name it. */
    fun hostOf(base: URL) = base.host + if (base.port > 0 && base.port != base.defaultPort) ":" + base.port else ""

    /** One row under "What it offers": a name, whether it is offered, and a line of detail. Text carries every state. */
    class FeatureRow(val name: String, val offered: Boolean, val detail: String)

    private fun millis(text: String): Long? = try {
        java.time.Instant.parse(text).toEpochMilli()
    } catch (e: Exception) {
        try { java.time.LocalDate.parse(text.take(10)).atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli() } catch (e2: Exception) { null }
    }

    private fun day(text: String) = millis(text)?.let { java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(it)) } ?: text
    private fun stamp(text: String) = millis(text)?.let { java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.UK).format(java.util.Date(it)) } ?: text

    /** The five rows. Welsh reports are stale after an hour, Scottish after 48 hours. */
    fun featureRows(graph: String?, postcodes: String?, fullLists: String?, wales: String?, scotland: String?, now: Long): List<FeatureRow> {
        val none = "Not offered by this service"
        fun traffic(name: String, updated: String?, longest: Long): FeatureRow {
            if (updated == null) return FeatureRow(name, false, none)
            val old = millis(updated)?.let { now - it > longest } ?: false
            return FeatureRow(name, true, (if (old) "Not updated since " else "Last updated ") + stamp(updated))
        }
        return listOf(
            FeatureRow("Routes, with lanes and walks", true, if (graph != null) "Map data from " + day(graph) else ""),
            if (postcodes != null) FeatureRow("Postcodes", true, "GeoNames, " + day(postcodes)) else FeatureRow("Postcodes", false, none),
            if (fullLists != null) FeatureRow("Full place lists", true, day(fullLists)) else FeatureRow("Full place lists", false, none),
            traffic("Welsh traffic reports", wales, 3_600_000L),
            traffic("Scottish road works", scotland, 48 * 3_600_000L),
        )
    }

    /** `d MMM yyyy, HH:mm` for the Checked fact. */
    fun checkedAt(ms: Long): String = java.text.SimpleDateFormat("d MMM yyyy, HH:mm", java.util.Locale.UK).format(java.util.Date(ms))
}
