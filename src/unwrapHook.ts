/**
 * Another plugin (Hats) may wrap a hook of ours to run it with its own marks off, and then sets this key on the wrapper to
 * the hook it wraps. Follows the key down to the root original, so a hook is compared by what it runs, not by its wrapper.
 * A function with no such key is its own root. A wrapper counts as ours only when its root is ours.
 */
const ORIGINAL = Symbol.for('extantape.hook.original')
export function unwrapHook(h: unknown): unknown {
  let at = h
  for (let i = 0; i < 32 && typeof at === 'function'; i++) {
    const next = (at as unknown as Record<symbol, unknown>)[ORIGINAL]
    if (typeof next !== 'function') break
    at = next
  }
  return at
}
