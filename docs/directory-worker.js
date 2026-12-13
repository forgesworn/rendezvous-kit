import { openDirectory } from './directory.js'
let directory
self.onmessage = async ({ data }) => {
  const { id, buffer, options } = data
  try {
    if (buffer) directory = await openDirectory(buffer, data.kind)
    self.postMessage({ id, results: options ? directory(options) : [] })
  } catch {
    self.postMessage({ id, failed: true })
  }
}
