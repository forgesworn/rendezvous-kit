import assert from 'node:assert/strict'
import { createNameIndex } from './names.js'
const names = ['The Gallery', 'Gallery Street', 'Gallery', 'L’École d’Art', 'Gallery', 'Mill & Hall', 'ගම්පහ']
const find = createNameIndex(names, (name) => name)
assert.deepEqual(find('Gallery'), [2, 4, 1, 0])
assert.deepEqual(find('gallery', { rank: (_, i) => -i, limit: 1 }), [4])
assert.deepEqual(find('gallery', { rank: (_, i) => (i === 1 ? 0 : Infinity) }), [1])
assert.deepEqual(find('st gal'), [1])
assert.deepEqual(find("l'ecole d'art"), [3])
assert.deepEqual(find('MILL and h'), [5])
assert.deepEqual(find('ගම්පහ'), [6])
assert.deepEqual(find('alle'), [])
assert.deepEqual(find('q Z'), [])
assert.deepEqual(find('   '), [])
assert.deepEqual(find('🎉'), [])
assert.throws(() => find('gallery', { limit: Infinity }))
const xs = Array.from({ length: 2000 }, (_, i) => ['The oak ' + i, i])
const lookup = createNameIndex(xs, (row) => row[0])
assert.deepEqual(lookup('oak', { rank: (row) => -row[1], limit: 3 }), [1999, 1998, 1997])
assert.deepEqual(lookup('oak 1234'), [1234])
console.log('Prefix matches, accent folding, ranking, exclusions and bounded results passed')

const stops = [
  ['Gallery', ['Town Gallery', 'Town Art Centre', 'GALlery']],
  ['Town Gallery', ['Town Gallery North']],
  ['Town Park', ['GALLERY', 'Galería', 'City Gardens']],
]
const multi = createNameIndex(
  stops,
  (r) => r[0],
  (r) => r[1],
)
assert.deepEqual(multi('Town Gallery'), [1, 0])
assert.deepEqual(multi('gallery'), [0, 2, 1])
assert.deepEqual(multi('town gallery', { rank: (_, i) => (i === 1 ? Infinity : 0) }), [0])
assert.deepEqual(multi('Gallery Gardens'), [])
assert.deepEqual(multi('Town City'), [])
assert.deepEqual(multi('Town Art', { limit: 1 }), [0])
assert.deepEqual(multi.matches('galeria'), [{ index: 2, name: 'Galería', exact: true }])
assert.deepEqual(multi.matches('art town'), [{ index: 0, name: 'Town Art Centre', exact: false }])
assert.deepEqual(multi('town', { rank: (_, i) => -i }), [2, 1, 0])
assert.deepEqual(multi('gallery', { limit: 2 }), [0, 2])
assert.deepEqual(
  find.matches('gal'),
  [1, 2, 4, 0].map((i) => ({ index: i, name: names[i], exact: false })),
)
console.log('Aliases retain a single source row, exact and prefix tiers, limits and exclusion')

const initials = createNameIndex(
  ['Town Centre', 'B.B.C.', 'R', 'R. S. Desk'],
  (s) => s,
  (s) => (s === 'Town Centre' ? ['T.C.'] : []),
)
assert.deepEqual(initials('T.C.'), [0])
assert.deepEqual(initials.matches('B B C'), [{ index: 1, name: 'B.B.C.', exact: true }])
assert.deepEqual(initials('R'), [])
assert.deepEqual(initials('R S'), [])
