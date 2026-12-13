import { strict as assert } from 'node:assert'
import { newKey, seal, open, validatePlan, mergeReply, calendar } from '../docs/session.js'
const key = newKey()
const plan = {
  people: [['gcpv', 'walk', 30, 1]],
  places: [['Cafe', 51, -1, 'cafe']],
  when: 0,
  choice: 0,
  votes: [0],
  fairness: 'min_max',
  id: newKey(),
  rev: 1,
}
const packed = await seal(plan, key, 'invite')
assert.ok(!packed.includes('Cafe'))
assert.deepEqual(validatePlan(await open(packed, key, 'invite')), plan)
await assert.rejects(open(packed, newKey(), 'invite'))
await assert.rejects(open(packed, key, 'reply'))
await assert.rejects(open('aaa' + packed.slice(3), key, 'invite'))
assert.throws(() => validatePlan({ ...plan, people: [['gcpvi000', 'walk', 30, 1]] }))
assert.throws(() => validatePlan({ ...plan, places: [['bad', 92, 1, 'cafe']] }))
const response = { id: plan.id, rev: 1, token: newKey(), person: ['u1', 'drive', 45, 1], vote: 0 }
const merged = mergeReply(plan, response, [])
assert.equal(merged.people.length, 2)
assert.deepEqual(merged.votes, [0, 0])
assert.throws(() => mergeReply(plan, response, [response.token]))
assert.throws(() => mergeReply(plan, { ...response, rev: 0 }, []))
const ics = calendar(['Tea;\nATTENDEE:foo, bar', 51, -1, 'cafe'], Date.UTC(2027, 0, 1))
assert.ok(ics.includes('DTSTART:20270101T000000Z') && !ics.includes('\nATTENDEE:'))
console.log('Invitation confidentiality, tamper, replay, revision and calendar tests passed')
