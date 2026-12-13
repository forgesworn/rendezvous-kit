// Flock's offline-area lifecycle, independent of circles, UI and renderer.
const filename = 'rendezvous-area.pmtiles'
/** Resolve a local Protomaps archive. No implicit download or network fallback. */
export async function openArea(file, { PMTiles, FileSource }) {
  if (!file || !file.size || file.size > 100 * 1024 * 1024)
    throw Error('Choose a vector PMTiles file up to 100 MB.')
  const archive = new PMTiles(new FileSource(new File([file], 'local.pmtiles')))
  const header = await archive.getHeader()
  if (
    header.tileType !== 1 ||
    header.maxZoom > 24 ||
    header.minLon >= header.maxLon ||
    header.minLat >= header.maxLat
  )
    throw Error('Invalid vector map bounds or format.')
  return { archive, header }
}
/** Retrieve a previously saved archive from browser-private storage. */
export async function savedArea() {
  const root = await navigator.storage.getDirectory()
  try {
    return await (await root.getFileHandle(filename)).getFile()
  } catch (e) {
    if (e.name === 'NotFoundError') return null
    throw e
  }
}
/** Persist a validated file only on user request. */
export async function saveArea(file) {
  const root = await navigator.storage.getDirectory()
  const handle = await root.getFileHandle(filename, { create: true })
  const writer = await handle.createWritable()
  try {
    await writer.write(file)
    await writer.close()
  } catch (err) {
    await writer.abort().catch(() => {})
    throw err
  }
}
/** Remove the stored archive, if present. */
export async function forgetArea() {
  const root = await navigator.storage.getDirectory()
  try {
    await root.removeEntry(filename)
  } catch (e) {
    if (e.name !== 'NotFoundError') throw e
  }
}
