'use client'

import { useEffect, useRef, useState } from 'react'

import { clock, clockWords, day, TARGET } from '../ui.js'
import { Player } from './Player.js'

/** A waiting video, as `reviewQueue` (from `/server`) gives it. */
export type ReviewQueueRow = {
  id: string
  youtubeId: string
  title: string
  creator: string
  publishedAt: string | null
  duration: number | null
  thumbnail: string | null
  description: string
  kind: string | null
  reason: string | null
  embeddable: boolean | null
  choice?: string | null
  topicState?: string | null
}
/** Which queue the rows come from; it decides the buttons. */
export type ReviewQueueName = 'waiting' | 'topics' | 'new' | 'hidden' | 'reviewed'

const n = (count: number, one: string, many: string) => (count === 1 ? `1 video ${one}` : `${count} videos ${many}`)
/** Each queue's heading, count line and empty line. */
const WORDS: Record<ReviewQueueName, { heading: string; count: (total: number) => string; empty: string }> = {
  waiting: { heading: 'Waiting for review', count: (t) => `${n(t, 'waits', 'wait')} for a yes.`, empty: 'Nothing waits for review here.' },
  topics: { heading: 'Topic pages to check', count: (t) => `${n(t, 'waits', 'wait')} before going on topic pages.`, empty: 'No videos wait for topic pages here.' },
  new: { heading: 'New and shown', count: (t) => `${n(t, 'is', 'are')} shown by the rules, not yet looked at by a person.`, empty: 'No new videos to look at here.' },
  hidden: { heading: 'Hidden by kind', count: (t) => `${n(t, 'is', 'are')} hidden because of their kind.`, empty: 'No videos are hidden by kind here.' },
  reviewed: { heading: 'Reviewed', count: (t) => `${n(t, 'has', 'have')} a person’s decision.`, empty: 'No videos have been reviewed here yet.' },
}
export type ReviewQueueLabels = {
  heading?: string
  waiting?: (n: number) => string
  empty?: string
  show?: string
  hide?: string
  shown?: (title: string) => string
  hidden?: (title: string) => string
  failed?: (title: string, why: string) => string
  saving?: (title: string) => string
  edit?: string
  approveTopic?: string
  rejectTopic?: string
  kind?: string
  saveKind?: string
}
export type ReviewQueueProps = {
  rows: ReviewQueueRow[]
  /** How many wait in all (the page may show fewer). */
  total: number
  /** Payload's API route, e.g. `/api`. */
  api: string
  /** The videos collection's slug. */
  collection?: string
  /** Where "Edit" goes: this path with the video's id after it, e.g. `/admin/collections/videos`. Left out, there's no Edit link. */
  editBase?: string
  kinds?: { label: string; value: string }[]
  labels?: ReviewQueueLabels
  /** The fetch to use; tests pass a fake. */
  fetcher?: typeof fetch
  /** Default `waiting`. */
  queue?: ReviewQueueName
  /** With topics: the videos' topic state field, for the topic queue's buttons. */
  topicStateField?: string
}

const WHY: Record<number, string> = {
  401: 'You’re signed out. Sign in again, then retry.',
  403: 'You can’t review this site’s videos.',
  404: 'That video is gone from the queue.',
  409: 'Another curator has already decided on this video.',
}

/**
 * A review queue: each video with real buttons named with its title. In `waiting`, "Always show" and "Always hide" go
 * through the plugin's review route (`reviewVideo`, with its atomic claim). In `new`, `hidden` and `reviewed` they, and
 * a kind picker with its own Save button, are plain updates with the person's own access. In `topics` the two buttons
 * put the video on topic pages or keep it off. Every change is said in a live region, and a decided video leaves the
 * list (it stays in `reviewed`, marked as pressed); focus then moves to the next video's first button, or to the
 * heading when none are left. A refusal is said in words and the video stays.
 */
export function ReviewQueue({ rows: initial, total: initialTotal, api, collection = 'videos', editBase, kinds, labels, fetcher, queue = 'waiting', topicStateField = 'speciesState' }: ReviewQueueProps) {
  const [rows, setRows] = useState(initial)
  const [total, setTotal] = useState(initialTotal)
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [problem, setProblem] = useState('')
  const [focusOn, setFocusOn] = useState<string | 'heading' | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const running = useRef(false)

  useEffect(() => {
    if (!focusOn) return
    if (focusOn === 'heading') heading.current?.focus()
    else list.current?.querySelector<HTMLButtonElement>(`[data-video="${focusOn}"] button[data-choice="show"]`)?.focus()
    setFocusOn(null)
  }, [focusOn])

  /**
   * One change to a video. The waiting queue's yes or no goes through the review route and its claim; every other
   * change is a plain update with the person's own access, which takes the claim, locks the video against the sync and
   * counts as a person's decision. `stays` keeps the row on the list (the Reviewed queue, or a new kind).
   */
  const save = async (row: ReviewQueueRow, data: Record<string, unknown>, said: string, stays = false, after?: (doc: { choice?: unknown; shown?: unknown; hiddenReason?: unknown }) => { said: string; stays: boolean }) => {
    if (running.current) return
    running.current = true
    setBusy(row.id)
    setProblem('')
    setStatus(labels?.saving ? labels.saving(row.title) : `Saving: ${row.title}`)
    try {
      const review = queue === 'waiting' && 'choice' in data
      const res = await (fetcher ?? fetch)(`${api}/${collection}/${encodeURIComponent(row.id)}${review ? '/review' : ''}`, {
        method: review ? 'POST' : 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      const body = (await res.json().catch(() => null)) as { errors?: { message?: string }[]; doc?: { choice?: unknown; shown?: unknown; hiddenReason?: unknown } } | null
      if (!res.ok) {
        const why = WHY[res.status] ?? body?.errors?.[0]?.message ?? 'Try again in a minute.'
        setStatus('')
        setProblem(labels?.failed ? labels.failed(row.title, why) : `Not saved: ${row.title}. ${why}`)
        return
      }
      // What the server saved decides what is said: a kind the site doesn't show also hides the video.
      const doc = body?.doc && typeof body.doc === 'object' ? body.doc : {}
      const outcome = after ? after(doc) : { said, stays }
      const choice = typeof data.choice === 'string' ? data.choice : doc.choice === 'show' || doc.choice === 'hide' ? doc.choice : undefined
      setStatus(outcome.said)
      if (outcome.stays) {
        setRows((list) => list.map((r) => (r.id === row.id ? { ...r, ...(choice ? { choice } : {}), ...(typeof data.kind === 'string' ? { kind: data.kind } : {}) } : r)))
        return
      }
      const at = rows.findIndex((r) => r.id === row.id)
      const left = rows.filter((r) => r.id !== row.id)
      setRows(left)
      setTotal((n) => Math.max(0, n - 1))
      setFocusOn(left.length ? (left[Math.min(at, left.length - 1)]!.id) : 'heading')
    } catch {
      setStatus('')
      setProblem(labels?.failed ? labels.failed(row.title, 'The connection failed.') : `Not saved: ${row.title}. The connection failed. Try again.`)
    } finally {
      running.current = false
      setBusy(null)
    }
  }

  const decide = (row: ReviewQueueRow, choice: 'show' | 'hide') =>
    save(row, { choice }, choice === 'show' ? (labels?.shown ? labels.shown(row.title) : `Always show: ${row.title}. Saved.`) : labels?.hidden ? labels.hidden(row.title) : `Always hide: ${row.title}. Saved.`, queue === 'reviewed')
  const kindDraft = useRef<Record<string, string>>({})

  const kindLabel = (k: string | null | undefined) => (k ? (kinds?.find((x) => x.value === k)?.label ?? k) : null)
  const showText = labels?.show ?? 'Always show'
  const hideText = labels?.hide ?? 'Always hide'

  return (
    <section aria-labelledby="playlists-review-heading" data-playlists-review>
      <h2 id="playlists-review-heading" ref={heading} tabIndex={-1}>
        {labels?.heading ?? WORDS[queue].heading}
      </h2>
      <p data-playlists-count>{labels?.waiting ? labels.waiting(total) : WORDS[queue].count(total)}</p>
      <p role="status" aria-live="polite" data-playlists-status>
        {status}
      </p>
      {problem ? (
        <p role="alert" data-playlists-problem>
          {problem}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p data-playlists-empty>{labels?.empty ?? WORDS[queue].empty}</p>
      ) : (
        <ul ref={list} style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '1.5rem' }}>
          {rows.map((row) => {
            const titleId = `playlists-review-${row.id}`
            const facts = [row.creator, day(row.publishedAt), kindLabel(row.kind)].filter(Boolean)
            return (
              <li key={row.id} data-video={row.id}>
                <article aria-labelledby={titleId} aria-busy={busy === row.id} style={{ display: 'grid', gap: '0.5rem', gridTemplateColumns: 'minmax(0, 1fr)', maxWidth: '40rem' }}>
                  <h3 id={titleId} style={{ margin: 0 }}>
                    {row.title}
                  </h3>
                  <p style={{ margin: 0 }}>
                    {facts.join(' · ')}
                    {row.duration ? (
                      <>
                        {facts.length ? ' · ' : ''}
                        <span aria-label={clockWords(row.duration)}>{clock(row.duration)}</span>
                      </>
                    ) : null}
                  </p>
                  {queue === 'reviewed' && row.choice ? (
                    <p style={{ margin: 0 }} data-playlists-choice>
                      <strong>Decided:</strong> {row.choice === 'show' ? showText : hideText}
                    </p>
                  ) : null}
                  {row.reason ? (
                    <p style={{ margin: 0 }}>
                      <strong>Why it waits:</strong> {row.reason}
                    </p>
                  ) : null}
                  <Player youtubeId={row.youtubeId} title={row.title} thumbnail={row.thumbnail} embeddable={row.embeddable} />
                  {row.description ? (
                    <details>
                      <summary style={{ minHeight: 44, display: 'flex', alignItems: 'center', cursor: 'pointer' }}>Description</summary>
                      <p style={{ whiteSpace: 'pre-wrap' }}>{row.description}</p>
                    </details>
                  ) : null}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                    {queue === 'topics' ? (
                      <>
                        <button type="button" data-choice="show" data-topic="approved" className="btn btn--style-primary btn--size-medium" style={{ ...TARGET, margin: 0 }} aria-label={`${labels?.approveTopic ?? 'Put on topic pages'}: ${row.title}`} aria-disabled={busy !== null} onClick={() => void save(row, { [topicStateField]: 'approved' }, `On topic pages: ${row.title}. Saved.`)}>
                          {labels?.approveTopic ?? 'Put on topic pages'}
                        </button>
                        <button type="button" data-topic="rejected" className="btn btn--style-secondary btn--size-medium" style={{ ...TARGET, margin: 0 }} aria-label={`${labels?.rejectTopic ?? 'Keep off topic pages'}: ${row.title}`} aria-disabled={busy !== null} onClick={() => void save(row, { [topicStateField]: 'rejected' }, `Kept off topic pages: ${row.title}. Saved.`)}>
                          {labels?.rejectTopic ?? 'Keep off topic pages'}
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" data-choice="show" className="btn btn--style-primary btn--size-medium" style={{ ...TARGET, margin: 0 }} aria-label={`${showText}: ${row.title}`} aria-disabled={busy !== null} aria-pressed={queue === 'reviewed' ? row.choice === 'show' : undefined} onClick={() => void decide(row, 'show')}>
                          {showText}
                        </button>
                        <button type="button" data-choice="hide" className="btn btn--style-secondary btn--size-medium" style={{ ...TARGET, margin: 0 }} aria-label={`${hideText}: ${row.title}`} aria-disabled={busy !== null} aria-pressed={queue === 'reviewed' ? row.choice === 'hide' : undefined} onClick={() => void decide(row, 'hide')}>
                          {hideText}
                        </button>
                      </>
                    )}
                    {queue !== 'waiting' && queue !== 'topics' && kinds?.length ? (
                      <span style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
                        <label htmlFor={`playlists-kind-${row.id}`}>{labels?.kind ?? 'Kind'}</label>
                        <select id={`playlists-kind-${row.id}`} defaultValue={row.kind ?? ''} style={{ minHeight: 44 }} onChange={(e) => void (kindDraft.current[row.id] = e.target.value)}>
                          {row.kind ? null : <option value="">Not set</option>}
                          {kinds.map((k) => (
                            <option key={k.value} value={k.value}>
                              {k.label}
                            </option>
                          ))}
                        </select>
                        <button type="button" data-kind-save className="btn btn--style-secondary btn--size-medium" style={{ ...TARGET, margin: 0 }} aria-label={`${labels?.saveKind ?? 'Save kind'}: ${row.title}`} aria-disabled={busy !== null} onClick={() => {
                          const kind = kindDraft.current[row.id] ?? row.kind
                          if (!kind || kind === row.kind) {
                            setProblem('')
                            setStatus(kind ? `Kind ${kindLabel(kind)} is already set: ${row.title}. Nothing to save.` : `Choose a kind first: ${row.title}. Nothing to save.`)
                            return
                          }
                          const label = kindLabel(kind)
                          void save(row, { kind }, '', true, (doc) => {
                            // A suggested kind: hidden with no choice, waiting for any curator's yes.
                            if (doc.shown !== true && (doc.choice ?? null) === null && typeof doc.hiddenReason === 'string' && doc.hiddenReason.startsWith('Suggested: '))
                              return { said: `Kind ${label}: ${row.title}. Saved and hidden: ${label} videos wait for a curator’s yes. It’s now under Waiting.`, stays: queue === 'reviewed' }
                            // Newly hidden by the kind: it's now an Always hide, so it moves to Reviewed.
                            if (doc.choice === 'hide' && row.choice !== 'hide') return { said: `Kind ${label}: ${row.title}. Saved and hidden, because the site doesn’t show ${label} videos.${queue === 'reviewed' ? '' : ' It’s now under Reviewed.'}`, stays: queue === 'reviewed' }
                            if (doc.shown === true && doc.choice === 'show') return { said: `Kind ${label}: ${row.title}. Saved. Still shown, because a person chose Always show.`, stays: true }
                            // Anything else that leaves New hidden is said as hidden, never as still shown.
                            if (queue === 'new' && doc.shown !== true) return { said: `Kind ${label}: ${row.title}. Saved and hidden.`, stays: false }
                            return { said: `Kind ${label}: ${row.title}. Saved.`, stays: true }
                          })
                        }}>
                          {labels?.saveKind ?? 'Save kind'}
                        </button>
                      </span>
                    ) : null}
                    {editBase ? (
                      <a href={`${editBase}/${encodeURIComponent(row.id)}`} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, minWidth: 44 }} aria-label={`${labels?.edit ?? 'Edit'}: ${row.title}`}>
                        {labels?.edit ?? 'Edit'}
                      </a>
                    ) : null}
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
