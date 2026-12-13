// Store a folded key per record and one posting per distinct two-character
// word prefix. The smallest posting list bounds work on multi-word queries.
/** Fold a place name for case, accents, apostrophes and punctuation. */
export const foldName = (text) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/['’]/gu, '')
    .replace(/&/gu, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * Index an immutable list by name. Returned indices refer to the original list.
 * Match word prefixes in any order. A lower caller rank wins within each
 * text match class. A non-finite rank excludes that result.
 */
export function createNameIndex(rows, nameOf) {
  const postings = new Map()
  const names = rows.map((row, i) => {
    const key = foldName(nameOf(row))
    for (const word of key.split(' ')) {
      if (word.length < 2) continue
      const prefix = word.slice(0, 2)
      let bucket = postings.get(prefix)
      if (!bucket) postings.set(prefix, (bucket = []))
      if (bucket.at(-1) !== i) bucket.push(i)
    }
    return ' ' + key
  })
  return function search(text, { limit = 6, rank } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw RangeError('Expected a limit between 1 and 100')
    const query = foldName(text)
    const words = query.split(' ')
    let pool
    for (const word of words) {
      if (word.length < 2) continue
      const bucket = postings.get(word.slice(0, 2))
      if (!bucket) return []
      if (!pool || bucket.length < pool.length) pool = bucket
    }
    if (!pool) return []
    const start = ' ' + query
    const tokens = words.map((w) => ' ' + w)
    const hits = []
    outer: for (const i of pool) {
      const name = names[i]
      for (const token of tokens) if (!name.includes(token)) continue outer
      const tier = name === start ? 0 : name.startsWith(start) ? 1 : 2
      const score = rank ? rank(rows[i], i) : 0
      if (!Number.isFinite(score)) continue
      let at = hits.length
      while (at) {
        const other = hits[at - 1]
        if (other.tier < tier || (other.tier === tier && other.score <= score)) break
        at--
      }
      if (at === limit) continue
      hits.splice(at, 0, { tier, score, i })
      if (hits.length > limit) hits.pop()
    }
    return hits.map((h) => h.i)
  }
}
