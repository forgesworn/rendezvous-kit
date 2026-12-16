// Checks navigation/native/nav.h against the Rust exports in
// navigation/core/src/ffi.rs: the same functions, in the same order, with
// the same parameter and return types. The linker matches names only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const rust = readFileSync(new URL('../core/src/ffi.rs', import.meta.url), 'utf8')
const header = readFileSync(new URL('../native/nav.h', import.meta.url), 'utf8')

const types = {
  '*const u8': 'const uint8_t *',
  '*mut u8': 'uint8_t *',
  usize: 'size_t',
  f64: 'double',
  u32: 'uint32_t',
  bool: 'bool',
  '*mut NavBuffer': 'NavBuffer *',
  '*const Plan': 'const NavPlan *',
  '*mut Plan': 'NavPlan *',
  '*const Trip': 'const NavTrip *',
  '*mut Trip': 'NavTrip *',
  '*const Session': 'const NavSession *',
  '*mut Session': 'NavSession *',
  '*const Towns': 'const NavTowns *',
  '*mut Towns': 'NavTowns *',
  '*const Directory': 'const NavDirectory *',
  '*mut Directory': 'NavDirectory *',
  '': 'void',
}
const squash = (s) => s.replace(/\s+/g, ' ').trim()
const map = (t) => {
  const c = types[squash(t)]
  assert.ok(c !== undefined, 'No C type for Rust ' + t)
  return c
}

const exported = [...rust.matchAll(/#\[no_mangle\]\s*pub (?:unsafe )?extern "C" fn (\w+)\(([^)]*)\)\s*(?:->\s*([^{]+?))?\s*\{/g)].map(([, name, params, ret]) => ({
  name,
  params: params.split(',').map(squash).filter(Boolean).map((p) => map(p.split(':')[1])),
  ret: map(ret ?? ''),
}))
const declared = [...header.matchAll(/^([A-Za-z][\w ]*?\s*\*?)\s*(nav_\w+)\(([^)]*)\);/gm)].map(([, ret, name, params]) => ({
  name,
  params: params === 'void' ? [] : params.split(',').map((p) => squash(p.replace(/\w+$/, '').replace(/\s*\*\s*$/, ' *'))),
  ret: squash(ret.replace(/\s*\*$/, ' *')),
}))

// The output buffer's fields, in order: the layout both sides share.
const fields = (body) => [...body.matchAll(/(\w+)\s*:\s*([^,\n]+)/g)].map(([, name, type]) => name + ' ' + map(type))
const rustBuffer = rust.match(/#\[repr\(C\)\]\s*pub struct NavBuffer \{([^}]*)\}/)
const cBuffer = header.match(/typedef struct NavBuffer \{([^}]*)\}/)
assert.ok(rustBuffer && cBuffer, 'NavBuffer is defined on both sides, #[repr(C)] in Rust')
assert.deepEqual(
  [...cBuffer[1].matchAll(/([\w ]+?\s*\*?)\s*(\w+);/g)].map(([, type, name]) => name + ' ' + squash(type.replace(/\s*\*$/, ' *'))),
  fields(rustBuffer[1].replaceAll('pub ', '')),
  'NavBuffer has the same fields in the same order',
)

assert.ok(exported.length >= 20, 'Found only ' + exported.length + ' Rust exports')
assert.deepEqual(declared.map((d) => d.name), exported.map((e) => e.name), 'nav.h names every export, in order')
for (const [i, e] of exported.entries()) assert.deepEqual(declared[i], e, e.name)
console.log('nav.h matches all ' + exported.length + ' Rust exports and the NavBuffer layout')
