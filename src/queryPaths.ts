/**
 * Where a filter, sort or distinct path leads, read from the collection's own fields as Payload built them (a host's
 * fields included). The answer is `own` only when every step of the path is a field stored on the record itself: a
 * plain field, a group, a named tab, an array or a blocks row, with a locale after a localized field. A relationship or
 * upload with nothing after it is its stored ID, so it counts as `own` too. A path that goes on through a relationship
 * or an upload is a `crossing`. A join, a virtual field, a field that holds no data, a name the collection doesn't have,
 * and anything else this doesn't know is `unknown`.
 */

type AnyField = {
  name?: string
  type?: string
  localized?: boolean
  virtual?: unknown
  hasMany?: boolean
  relationTo?: unknown
  fields?: AnyField[]
  tabs?: AnyField[]
  blocks?: AnyBlock[]
  blockReferences?: (AnyBlock | string)[]
}
type AnyBlock = { slug?: string; fields?: AnyField[] }

export type PathContext = { locales: string[]; blocks: AnyBlock[] }

export type PathAnswer = { kind: 'own' } | { kind: 'crossing'; field: AnyField; rest: string[] } | { kind: 'unknown' }

const OWN: PathAnswer = { kind: 'own' }
const UNKNOWN: PathAnswer = { kind: 'unknown' }

/** Field types whose value is stored as one value on the record. */
const LEAF = new Set(['text', 'textarea', 'email', 'number', 'select', 'radio', 'checkbox', 'date', 'code', 'point', 'richText', 'json'])

/** The named fields at one level: rows, collapsibles, unnamed groups and unnamed tabs are looked through. */
function named(fields: readonly AnyField[] | undefined): AnyField[] {
  const out: AnyField[] = []
  for (const f of fields ?? []) {
    if (f.type === 'tabs') for (const tab of f.tabs ?? []) tab.name ? out.push({ ...tab, type: 'tab' }) : out.push(...named(tab.fields))
    else if (!f.name && f.fields) out.push(...named(f.fields))
    else if (f.name) out.push(f)
  }
  return out
}

/** A query path in segments: no sort sign, GraphQL's `__` read as a dot. */
export const segmentsOf = (path: string): string[] =>
  path
    .trim()
    .replace(/^[-+]/, '')
    .replace(/__/g, '.')
    .split('.')

/** The paths after a localized field may start with one of the config's locales. */
function afterLocale(f: AnyField, rest: string[], ctx: PathContext): string[] {
  return f.localized && rest.length && ctx.locales.includes(rest[0]!) ? rest.slice(1) : rest
}

function inBlocks(f: AnyField, rest: string[], ctx: PathContext): PathAnswer {
  if (rest.length === 1 && ['id', 'blockType', 'blockName'].includes(rest[0]!)) return OWN
  const all: (AnyBlock | undefined)[] = [...(f.blocks ?? []), ...(f.blockReferences ?? []).map((b) => (typeof b === 'string' ? ctx.blocks.find((x) => x.slug === b) : b))]
  if (all.some((b) => !b)) return UNKNOWN
  // Payload may match the path in any block that has the name, so every such block has to keep it on the record.
  const answers = (all as AnyBlock[]).filter((b) => named(b.fields).some((x) => x.name === rest[0])).map((b) => walk(b.fields ?? [], rest, ctx, false))
  return answers.length && answers.every((a) => a.kind === 'own') ? OWN : UNKNOWN
}

function walk(fields: readonly AnyField[], segments: string[], ctx: PathContext, root: boolean): PathAnswer {
  const [head, ...tail] = segments
  if (!head) return UNKNOWN
  const f = named(fields).find((x) => x.name === head)
  if (!f) return root && head === 'id' && !tail.length ? OWN : UNKNOWN
  if (f.virtual) return UNKNOWN
  const rest = afterLocale(f, tail, ctx)
  switch (f.type) {
    case 'group':
    case 'tab':
      return rest.length ? walk(f.fields ?? [], rest, ctx, false) : OWN
    case 'array':
      if (!rest.length) return OWN
      if (rest.length === 1 && rest[0] === 'id') return OWN
      return walk(f.fields ?? [], rest, ctx, false)
    case 'blocks':
      return rest.length ? inBlocks(f, rest, ctx) : OWN
    case 'relationship':
    case 'upload':
      if (!rest.length) return OWN
      // A polymorphic relationship stores `relationTo` and `value` on the record.
      if (Array.isArray(f.relationTo)) return rest.length === 1 && (rest[0] === 'relationTo' || rest[0] === 'value') ? OWN : UNKNOWN
      return { kind: 'crossing', field: f, rest }
    case 'json':
      // A path inside a JSON value reads what's stored in it.
      return OWN
    default:
      return f.type && LEAF.has(f.type) && !rest.length ? OWN : UNKNOWN
  }
}

/** Where a path on a collection with these fields leads. */
export function resolvePath(fields: readonly AnyField[], path: string, ctx: PathContext): PathAnswer {
  if (typeof path !== 'string' || !path.trim()) return UNKNOWN
  const segments = segmentsOf(path)
  if (segments.some((s) => !s)) return UNKNOWN
  return walk(fields, segments, ctx, true)
}

/** The locales and the shared blocks of a Payload config, for `resolvePath`. Missing parts are empty. */
export function pathContext(config: unknown): PathContext {
  const c = (config ?? {}) as { localization?: { localeCodes?: unknown } | false; blocks?: unknown }
  const codes = c.localization && Array.isArray(c.localization.localeCodes) ? c.localization.localeCodes.filter((x): x is string => typeof x === 'string') : []
  return { locales: codes, blocks: Array.isArray(c.blocks) ? (c.blocks as AnyBlock[]) : [] }
}
