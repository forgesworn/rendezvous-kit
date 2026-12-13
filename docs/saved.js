// The service worker only serves the application shell. A saved route uses a
// separate, scope-specific cache and is read by the app via CacheStorage only.
const scope = new URL('./', import.meta.url)
const key = 'rendezvous-journey:' + scope.href
const entry = new URL('saved-journey', scope).href
/** Make the fixed assets available for offline use. */
export async function installShell() {
  if (!navigator.serviceWorker) throw Error('Offline use needs a browser with service workers.')
  await navigator.serviceWorker.register('./offline.js')
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(Error('Offline installation timed out.')), 60000)),
  ])
  if (!registration.active || registration.scope !== scope.href) throw Error('Offline planner unavailable.')
}
// A deletion requested while an offline install is in progress wins.
let generation = 0
/** Store just the selected journey after explicit confirmation. */
export async function saveJourney(journey) {
  const token = ++generation
  await installShell()
  if (token !== generation) throw Error('Cancelled')
  const cache = await caches.open(key)
  if (token !== generation) throw Error('Cancelled')
  await cache.put(entry, Response.json(journey))
}
/** Read the saved journey without requesting any URL from the server. */
export async function readJourney() {
  const res = await caches.match(entry, { cacheName: key })
  if (!res) throw Error('No saved journey. Open a road journey and choose Save offline.')
  return res.json()
}
/** Delete the local route independently of the offline street archive. */
export async function forgetJourney() {
  generation++
  await caches.delete(key)
}
