/** Validate that a string is an HTTP(S) URL. Returns the URL with trailing slash stripped. */
export function validateHttpUrl(url, label) {
    let parsed;
    try {
        parsed = new URL(url);
    }
    catch {
        throw new TypeError(`${label}: invalid URL "${url}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new TypeError(`${label}: must use http or https, got "${parsed.protocol}"`);
    }
    return url.replace(/\/$/, '');
}
/** Validate and clamp a timeout value in milliseconds. Returns clamped value (1000–120000). */
export function validateTimeout(ms, label, defaultMs = 30_000) {
    const val = ms ?? defaultMs;
    if (!Number.isFinite(val) || val <= 0) {
        throw new RangeError(`${label}: timeoutMs must be a positive finite number, got ${val}`);
    }
    return Math.max(1_000, Math.min(120_000, Math.round(val)));
}
/** Truncate a string for use in error messages. */
export function truncateBody(text, maxLen = 200) {
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
}
/** Parse JSON from a Response, throwing a descriptive error on failure. */
export async function safeJson(res, context) {
    try {
        return await res.json();
    }
    catch {
        throw new Error(`${context}: response body is not valid JSON`);
    }
}
/** Normalise unrouteable, missing or malformed measures without treating a real zero as absent. */
export function normaliseMetric(value, divisor) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value / divisor : -1;
}
/** Combine caller cancellation and request timeout, including runtimes without AbortSignal.any. */
export function requestSignal(timeoutMs, caller) {
    const timeout = AbortSignal.timeout(timeoutMs);
    if (!caller)
        return timeout;
    caller.throwIfAborted();
    if (typeof AbortSignal.any === 'function')
        return AbortSignal.any([timeout, caller]);
    const controller = new AbortController();
    const stop = (e) => {
        timeout.removeEventListener('abort', stop);
        caller.removeEventListener('abort', stop);
        controller.abort(e.target.reason);
    };
    timeout.addEventListener('abort', stop);
    caller.addEventListener('abort', stop);
    return controller.signal;
}
