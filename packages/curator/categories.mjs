export const categories = [
  'summary',
  'fact',
  'decision',
  'guide',
  'preference',
  'constraint',
  'lesson',
  'principle',
]
export const strategies = ['keep', 'clean', 'rewrite', 'summarize', 'generalize', 'translate']

export function tagsFor(item) {
  const values = item.categories ?? [item.category ?? 'summary']
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > categories.length ||
    values.some((x) => !categories.includes(x))
  )
    throw Error('Invalid categories')
  return [...new Set(values)]
}

// Only compare explicit code references. Missing identifiers are a review cue, never a quality score.
export function omissions(row, variants) {
  if (!row.project || !variants || !Object.keys(variants).length) return []
  const raw = row.body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  const refs = new Set()
  for (const m of raw.matchAll(
    /\x60([a-zA-Z][\w./$-]{2,119})\x60|\b([a-zA-Z]\w{1,50}\.[a-zA-Z]\w{1,50}_\w{1,50})\b/g,
  )) {
    const v = m[1] || m[2]
    if (/[._/]/.test(v)) refs.add(v)
  }
  return [...refs].filter((v) =>
    Object.values(variants).some((copy) => !(copy.title + '\n' + copy.body).includes(v)),
  )
}
