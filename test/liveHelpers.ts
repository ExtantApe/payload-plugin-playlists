import type { PlaylistsOptions } from '../src/index.js'
import { KINDS } from './harness.js'

/** The harness kinds plus a shown kind (`episode`) and a suggested kind (`stream`), for the live tests. */
export const LIVE_KINDS = [...KINDS, { label: 'Episode', value: 'episode' }, { label: 'Stream', value: 'stream' }]
export const withLive =
  (live: PlaylistsOptions['live'] | undefined, more: Partial<PlaylistsOptions> = {}) =>
  (o: PlaylistsOptions): PlaylistsOptions => ({ ...o, kinds: LIVE_KINDS, shownKinds: ['care', 'species-profile', 'build', 'episode'], suggestedKinds: ['stream'], ...(live ? { live } : {}), ...more })
