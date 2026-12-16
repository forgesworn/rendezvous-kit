// Your own service for development and test builds, read from outside the
// repository so no address or key is ever committed:
//   navigation/local/service.json   { "address": "https://...", "key": "..." }   (untracked)
//   --service URL                   overrides the address; the key still comes from the file
// Public builds use neither and carry no service at all.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const file = fileURLToPath(new URL('../local/service.json', import.meta.url))
const keyShape = /^[A-Za-z0-9_-]{43}$/

/** The base URL as the apps hold it: https, no credentials, query or fragment, a trailing slash. */
export function checkedAddress(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error('Use an HTTPS service address without credentials, query or fragment.')
  return url.href.replace(/\/*$/, '/')
}

/** The service for a test build, or null for a public one. `named` is the --service value, if any. */
export function localService(named) {
  let saved = null
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw Error('navigation/local/service.json could not be read as JSON.')
  }
  const address = named ?? saved?.address
  if (!address) return null
  if (!keyShape.test(saved?.key ?? '')) throw Error('A test build needs a key: put { "address", "key" } in navigation/local/service.json (untracked).')
  return { address: checkedAddress(address), key: saved.key }
}
