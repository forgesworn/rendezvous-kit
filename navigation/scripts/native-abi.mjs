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
  '*mut NavBuffer': 'NavBuffer *',
  '*const Plan': 'const NavPlan *',
  '*mut Plan': 'NavPlan *',
  '*const Session': 'const NavSession *',
  '*mut Session': 'NavSession *',
  '*const Towns': 'const NavTowns *',
  '*mut Towns': 'NavTowns *',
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

assert.ok(exported.length >= 20, 'Found only ' + exported.length + ' Rust exports')
assert.deepEqual(declared.map((d) => d.name), exported.map((e) => e.name), 'nav.h names every export, in order')
for (const [i, e] of exported.entries()) assert.deepEqual(declared[i], e, e.name)
console.log('nav.h matches all ' + exported.length + ' Rust exports')
