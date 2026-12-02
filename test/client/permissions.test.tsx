// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ACTIONS, DEFAULT_GRANTS } from '../../src/actions.js'

// The permissions screen: a checkbox for each action and each role or position, labeled as a sentence, writing the whole
// list each time. The form hook is made up; nothing leaves the test.
let value: unknown
const setValue = vi.fn((v: unknown) => {
  value = v
})
vi.mock('@payloadcms/ui', () => ({ useField: () => ({ value, setValue }) }))

const { PermissionsGrid, effective } = await import('../../src/client/PermissionsGrid.js')

afterEach(() => {
  cleanup()
  value = undefined
  setValue.mockClear()
})

describe('PermissionsGrid', () => {
  it('shows the plugin defaults when nothing is saved', () => {
    expect(effective(undefined)['syncNow']).toEqual(['edit'])
    expect(effective('junk')['review.decide']).toEqual(['curate', 'edit'])
    render(<PermissionsGrid path="grants" positions={['producer']} />)
    const sync = screen.getByLabelText('Editors may run Sync now on a creator') as HTMLInputElement
    expect(sync.checked).toBe(true)
    expect((screen.getByLabelText('Curators may run Sync now on a creator') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('People in the position producer may run Sync now on a creator') as HTMLInputElement).checked).toBe(false)
  })
  it('has one labeled checkbox for every action and holder, each big enough to tap', () => {
    render(<PermissionsGrid path="grants" positions={['producer', 'intern']} />)
    expect(screen.getAllByRole('checkbox')).toHaveLength(ACTIONS.length * 4)
    expect(screen.getAllByRole('group').length).toBeGreaterThan(ACTIONS.length)
    for (const box of screen.getAllByRole('checkbox')) expect((box as HTMLInputElement).style.width).toBe('20px')
  })
  it('writes the whole list for every action when one box changes', () => {
    render(<PermissionsGrid path="grants" positions={['producer']} />)
    fireEvent.click(screen.getByLabelText('People in the position producer may run Sync now on a creator'))
    const saved = setValue.mock.calls[0]![0] as Record<string, string[]>
    expect(Object.keys(saved).sort()).toEqual(ACTIONS.map((a) => a.key).sort())
    expect(saved['syncNow']).toEqual(['edit', 'position:producer'])
    expect(saved['review.decide']).toEqual([...DEFAULT_GRANTS['review.decide']])
  })
  it('takes a holder away, and an empty list means admins only', () => {
    render(<PermissionsGrid path="grants" />)
    fireEvent.click(screen.getByLabelText('Editors may run Sync now on a creator'))
    expect((setValue.mock.calls[0]![0] as Record<string, string[]>)['syncNow']).toEqual([])
  })
  it('keeps a saved position the site no longer offers, so nothing is dropped silently', () => {
    value = { syncNow: ['position:gone'] }
    render(<PermissionsGrid path="grants" positions={['producer']} />)
    expect((screen.getByLabelText('People in the position gone may run Sync now on a creator') as HTMLInputElement).checked).toBe(true)
  })
  it('Use the defaults writes the plugin’s defaults', () => {
    value = { syncNow: [] }
    render(<PermissionsGrid path="grants" />)
    fireEvent.click(screen.getByRole('button', { name: 'Use the defaults' }))
    expect((setValue.mock.calls[0]![0] as Record<string, string[]>)['syncNow']).toEqual(['edit'])
  })
  it('read-only turns every control off, and the admin-only list is shown', () => {
    render(<PermissionsGrid path="grants" readOnly />)
    for (const box of screen.getAllByRole('checkbox')) expect((box as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Use the defaults' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Admins only')).toBeTruthy()
  })
  it('says so when no positions are set up', () => {
    render(<PermissionsGrid path="grants" />)
    expect(screen.getByText(/No positions are set up/)).toBeTruthy()
  })
})
