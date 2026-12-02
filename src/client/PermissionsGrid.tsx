'use client'

import { useField } from '@payloadcms/ui'

import { ACTIONS, ADMIN_ONLY, DEFAULT_GRANTS, GROUPS, holderLabel, positionHolder, POSITION_PREFIX, type Grants, type Holder, type PlaylistsAction } from '../actions.js'
import { TARGET } from '../ui.js'

export type PermissionsGridProps = {
  /** The path of the `grants` field in the form. */
  path: string
  /** The position names the site offers. */
  positions?: string[]
  readOnly?: boolean
}

const isHolderList = (v: unknown): v is Holder[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** What the screen shows: the saved list for each action, or the plugin's default where nothing is saved. */
export function effective(value: unknown): Record<PlaylistsAction, Holder[]> {
  const saved = value && typeof value === 'object' && !Array.isArray(value) ? (value as Grants) : {}
  return Object.fromEntries(ACTIONS.map((a) => [a.key, isHolderList(saved[a.key]) ? [...saved[a.key]!] : [...DEFAULT_GRANTS[a.key]]])) as Record<PlaylistsAction, Holder[]>
}

/**
 * Who may do each staff action on one site: a checkbox for each role and position, grouped by what the action touches.
 * Each checkbox has a label that reads as a sentence, so it makes sense on its own. It writes the whole list for every
 * action, so what is saved is what is on the screen. Admins always keep everything and aren't listed.
 */
export function PermissionsGrid({ path, positions = [], readOnly }: PermissionsGridProps) {
  const { value, setValue } = useField<unknown>({ path })
  const now = effective(value)
  const extra = new Set<Holder>()
  for (const list of Object.values(now)) for (const h of list) if (h.startsWith(POSITION_PREFIX) && !positions.includes(h.slice(POSITION_PREFIX.length))) extra.add(h)
  const holders: Holder[] = ['curate', 'edit', ...positions.map(positionHolder), ...extra]
  const toggle = (action: PlaylistsAction, holder: Holder, on: boolean) => {
    const list = now[action].filter((h) => h !== holder)
    setValue({ ...now, [action]: on ? [...list, holder] : list })
  }
  return (
    <div data-playlists-permissions style={{ marginBottom: 'var(--base, 1rem)' }}>
      <p>
        Choose who may do each staff action on this site. Admins always keep every action and aren’t listed. Until a site saves this, the defaults apply, which are the plugin’s original rules. These choices reach this site only.
      </p>
      {positions.length ? null : <p>No positions are set up, so only curators and editors are offered.</p>}
      {GROUPS.map((group) => (
        <fieldset key={group} style={{ margin: '0 0 1rem', padding: '0.5rem 1rem' }}>
          <legend>
            <strong>{group}</strong>
          </legend>
          {ACTIONS.filter((a) => a.group === group).map((a) => (
            <fieldset key={a.key} style={{ margin: '0 0 0.5rem', padding: '0.25rem 0.75rem', border: 'none', borderTop: '1px solid var(--theme-elevation-150, #ccc)' }}>
              <legend>{a.title}</legend>
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: '0 1.5rem' }}>
                {holders.map((h) => (
                  <li key={h}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', minHeight: 44 }}>
                      <input type="checkbox" checked={now[a.key].includes(h)} disabled={readOnly} onChange={(e) => toggle(a.key, h, e.target.checked)} style={{ width: 20, height: 20 }} />
                      <span>
                        {holderLabel(h)} may {a.phrase}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          ))}
        </fieldset>
      ))}
      <button type="button" className="btn btn--style-secondary btn--size-medium" style={{ ...TARGET, margin: '0 0 1rem' }} disabled={readOnly} onClick={() => setValue(Object.fromEntries(ACTIONS.map((a) => [a.key, [...a.defaults]])))}>
        Use the defaults
      </button>
      <h3>Admins only</h3>
      <p style={{ marginTop: 0 }}>These can’t be given to anyone else:</p>
      <ul>
        {ADMIN_ONLY.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  )
}
