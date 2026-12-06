import { DefaultTemplate } from '@payloadcms/next/templates'
import type { AdminViewServerProps, Payload, PayloadRequest } from 'payload'

import { PermissionsGrid } from '../client/PermissionsGrid.js'
import { ReviewQueue } from '../client/ReviewQueue.js'
import { SyncNowButton } from '../client/SyncNowButton.js'
import { topicNames } from '../collections.js'
import { queueSitesOf, reviewQueueCount } from '../curation.js'
import { positionNames } from '../permissions.js'
import { isError } from '../server/result.js'
import { QUEUES, reviewQueue, type QueueName } from '../server/staff.js'
import { optionsOf } from '../sync.js'
import { LINK_TARGET } from '../ui.js'

const TABS: Record<QueueName, { label: string; hint: string }> = {
  waiting: { label: 'Waiting', hint: 'Picked videos, feed-only ones and videos of a suggested kind. None of them is public until a curator says yes.' },
  topics: { label: 'Topic pages', hint: 'Videos that wait for a yes before going on topic pages. Either answer keeps the sync from changing the video, so a hidden one stays hidden until someone shows it.' },
  new: { label: 'New', hint: 'The public can see these now, by the rules, and no person has looked at them yet. Hide any that shouldn’t be shown. Saving a kind the site doesn’t show hides the video as an Always hide. Saving a suggested kind hides it too, and it waits under Waiting for a curator’s yes.' },
  hidden: { label: 'Hidden by kind', hint: 'Hidden because of their kind. Show any that should be shown. A corrected kind is saved, and the video stays hidden until someone shows it.' },
  reviewed: { label: 'Reviewed', hint: 'Videos a person has decided, newest change first. Change a decision here.' },
}
const text = (v: unknown) => (typeof v === 'string' ? v : undefined)

/**
 * The review queues in the admin, one tab each, with how many each holds, a creator and kind filter, and pages. The
 * lists come from `reviewQueue`, which refuses anyone who isn't a curator or editor and reads with their own access;
 * the buttons post to the plugin's review route or update the video with the person's own access.
 */
export async function ReviewView({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, permissions, visibleEntities, locale } = initPageResult
  const o = optionsOf(req.payload)
  const admin = req.payload.config.routes.admin
  const page = text(searchParams?.page)
  const creator = text(searchParams?.creator)
  const kind = text(searchParams?.kind)
  const result = await reviewQueue(req, { page, queue: text(searchParams?.queue), creator, kind })
  const here = `${admin}${o.adminReviewPath}`
  const link = (params: Record<string, string | number | undefined | null>) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v))
    const s = q.toString()
    return s ? `${here}?${s}` : here
  }
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} req={req} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <div className="gutter--left gutter--right" style={{ paddingBlock: 'calc(var(--base) * 2)', maxWidth: 900 }}>
        <h1>Video review</h1>
        {isError(result) ? (
          <p role="alert">{result.error.message}</p>
        ) : (
          <>
            <nav aria-label="Review queues">
              <ul style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1.25rem', listStyle: 'none', padding: 0, margin: '0 0 0.5rem' }}>
                {QUEUES.filter((q) => result.counts[q] !== undefined).map((q) => (
                  <li key={q}>
                    <a href={link({ queue: q === 'waiting' ? null : q, creator, kind })} aria-current={q === result.queue ? 'page' : undefined} style={{ ...LINK_TARGET, fontWeight: q === result.queue ? 700 : undefined }}>
                      {TABS[q].label} ({result.counts[q]})
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <p style={{ marginTop: 0 }}>{TABS[result.queue].hint}</p>
            <form method="get" action={here} aria-label="Filter the queue" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem', alignItems: 'end', marginBottom: '1rem' }}>
              {result.queue === 'waiting' ? null : <input type="hidden" name="queue" value={result.queue} />}
              <span style={{ display: 'flex', flexDirection: 'column' }}>
                <label htmlFor="playlists-filter-creator">Creator</label>
                <select id="playlists-filter-creator" name="creator" defaultValue={creator ?? ''} style={{ minHeight: 44 }}>
                  <option value="">All creators</option>
                  {result.creators.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </span>
              <span style={{ display: 'flex', flexDirection: 'column' }}>
                <label htmlFor="playlists-filter-kind">Kind</label>
                <select id="playlists-filter-kind" name="kind" defaultValue={kind ?? ''} style={{ minHeight: 44 }}>
                  <option value="">All kinds</option>
                  {o.kinds.map((k) => (
                    <option key={k.value} value={k.value}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </span>
              <button type="submit" className="btn btn--style-secondary btn--size-medium" style={{ minHeight: 44, margin: 0 }}>
                Filter
              </button>
            </form>
            <ReviewQueue key={`${result.queue}-${result.page}`} queue={result.queue} topicStateField={o.topics ? topicNames(o).state : undefined} rows={result.rows} total={result.total} api={req.payload.config.routes.api} collection={o.collections.videos} editBase={`${admin}/collections/${o.collections.videos}`} kinds={o.kinds.map((k) => ({ label: k.label, value: k.value }))} />
            {result.pages > 1 ? (
              <nav aria-label="Pages" style={{ display: 'flex', flexWrap: 'wrap', gap: '0 1rem', alignItems: 'center', marginTop: '1.5rem' }}>
                {result.page > 1 ? (
                  <a href={link({ queue: result.queue === 'waiting' ? null : result.queue, creator, kind, page: result.page - 1 })} rel="prev" style={LINK_TARGET}>
                    Newer videos
                  </a>
                ) : null}
                <span aria-current="page">
                  Page {result.page} of {result.pages}
                </span>
                {result.page < result.pages ? (
                  <a href={link({ queue: result.queue === 'waiting' ? null : result.queue, creator, kind, page: result.page + 1 })} rel="next" style={LINK_TARGET}>
                    Older videos
                  </a>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </div>
    </DefaultTemplate>
  )
}

/** The admin nav's link to the review queue, with how many wait. Only curators, editors and admins see it. */
export async function ReviewNavLink({ payload, user }: { payload: Payload; user?: unknown }) {
  if (!user) return null
  const o = optionsOf(payload)
  const req = { user, payload, context: {} } as unknown as PayloadRequest
  if (!(await queueSitesOf(o, req))) return null
  const waiting = await reviewQueueCount(payload, { req })
  return (
    <a className="nav__link" href={`${payload.config.routes.admin}${o.adminReviewPath}`} style={{ display: 'flex', alignItems: 'center', minHeight: 44 }}>
      <span className="nav__link-label">Video review{waiting ? ` (${waiting} waiting)` : ''}</span>
    </a>
  )
}

/** The creator's Sync now field: a UI field, so it stores nothing. */
export function SyncNowField({ id, payload, collectionSlug }: { id?: number | string; payload: Payload; collectionSlug?: string }) {
  return <SyncNowButton id={id ?? null} api={payload.config.routes.api} collection={collectionSlug ?? optionsOf(payload).collections.creators} />
}

// The permissions record's screen: the checkboxes for each action, with the position names the site offers.
export async function PermissionsField({ path, payload, readOnly }: { path?: string; payload: Payload; readOnly?: boolean }) {
  return <PermissionsGrid path={path ?? 'grants'} positions={await positionNames(optionsOf(payload), payload)} readOnly={readOnly} />
}
