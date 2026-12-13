import assert from 'node:assert/strict'
import { startPreview } from './preview.mjs'
const one = await startPreview()
try {
  const port = Number(new URL(one.site).port)
  assert.ok(port)
  await assert.rejects(startPreview(port), { code: 'EADDRINUSE' })
  const two = await startPreview()
  try {
    assert.notEqual(one.site, two.site)
    await one.close()
    await assert.rejects(fetch(one.site))
    assert.equal((await fetch(two.site)).status, 200)
  } finally {
    await two.close()
  }
} finally {
  await one.close()
}
console.log('Concurrent browser previews, port conflict, independent stop and cleanup passed')
