import type { ResolvedOptions } from './types.js'

/** What the creator's `syncState.live` marker says, or `bad` when it is there but isn't the shape the sync writes. */
export type LiveMarker = { kind: 'none' } | { kind: 'bad' } | { kind: 'ok'; kinds: string[] }

const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

export function markerOf(syncState: unknown): LiveMarker {
  if (!plain(syncState) || !('live' in syncState) || syncState.live === undefined || syncState.live === null) return { kind: 'none' }
  const m = syncState.live
  if (!plain(m) || !Array.isArray(m.kinds) || !m.kinds.every((k) => typeof k === 'string')) return { kind: 'bad' }
  return { kind: 'ok', kinds: m.kinds as string[] }
}

/** The kinds a recording may be waiting under now: the site's live kinds and shown kinds while live is on, and the marker's. */
export function liveKindsOf(o: ResolvedOptions, marker: LiveMarker): string[] {
  const now = o.liveOpt ? [...o.liveOpt.kinds, ...o.shownKinds] : []
  return [...new Set([...now, ...(marker.kind === 'ok' ? marker.kinds : [])])]
}
