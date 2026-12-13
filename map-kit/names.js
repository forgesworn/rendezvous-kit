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
 * Index an immutable list by name and optional alternative names.
 * Word prefixes can appear in any order within one name. Return each row once.
 * A lower rank wins within a text match class. A non-finite rank excludes a row.
 */
export function createNameIndex(rows, nameOf, aliasesOf) {
  const postings = new Map()
  const alternatives = new Map()
  function post(prefix, i) {
    let bucket = postings.get(prefix)
    if (!bucket) postings.set(prefix, (bucket = []))
    if (bucket.at(-1) !== i) bucket.push(i)
  }
  function indexName(name, i) {
    const key = foldName(name)
    let indexed = false
    for (const word of key.split(' ')) {
      if (word.length < 2) continue
      post(word.slice(0, 2), i)
      indexed = true
    }
    // A complete set of initials is useful, but indexing every single
    // letter would produce large ambiguous buckets. The spaces keep
    // these keys distinct from the normal two-character prefixes.
    if (!indexed && key.length >= 3) post(key, i)
    return ' ' + key
  }
  const names = rows.map((row, i) => {
    const primary = indexName(nameOf(row), i)
    const extra = aliasesOf?.(row)
    if (extra?.length)
      alternatives.set(
        i,
        extra.map((name) => ({ name, key: indexName(name, i) })),
      )
    return primary
  })
  function matches(text, { limit = 6, rank } = {}) {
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
    if (!pool && query.length >= 3) pool = postings.get(query)
    if (!pool) return []
    const start = ' ' + query
    const tokens = words.map((w) => ' ' + w)
    // Primary names win ties, but an exact alias beats a partial primary.
    function tierOf(name) {
      if (name === start) return 0
      if (name.startsWith(start)) return 2
      for (const token of tokens) if (!name.includes(token)) return Infinity
      return 4
    }
    const hits = []
    for (const i of pool) {
      let tier = tierOf(names[i]),
        alias
      const extra = alternatives.get(i)
      if (tier && extra) {
        for (const alt of extra) {
          const order = tierOf(alt.key) + 1
          if (order < tier) {
            tier = order
            alias = alt.name
          }
        }
      }
      if (tier === Infinity || (hits.length === limit && hits[limit - 1].tier < tier)) continue
      const score = rank ? rank(rows[i], i) : 0
      if (!Number.isFinite(score)) continue
      let at = hits.length
      while (at) {
        const other = hits[at - 1]
        if (other.tier < tier || (other.tier === tier && other.score <= score)) break
        at--
      }
      if (at === limit) continue
      hits.splice(at, 0, { tier, score, i, alias })
      if (hits.length > limit) hits.pop()
    }
    return hits
  }
  const search = (text, options) => matches(text, options).map((hit) => hit.i)
  search.matches = (text, options) =>
    matches(text, options).map(({ i, alias, tier }) => ({
      index: i,
      name: alias ?? nameOf(rows[i]),
      exact: tier < 2,
    }))
  return search
}
