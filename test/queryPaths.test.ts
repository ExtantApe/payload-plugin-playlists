import { describe, expect, it } from 'vitest'

import { pathContext, resolvePath, segmentsOf } from '../src/queryPaths.js'

// Where a query path leads, read from a collection's fields. Only paths that stay on the record are `own`.

const fields = [
  { name: 'title', type: 'text' },
  { name: 'claim', type: 'text', localized: true },
  { name: 'meta', type: 'group', fields: [{ name: 'note', type: 'textarea' }, { name: 'inner', type: 'group', fields: [{ name: 'deep', type: 'number' }] }] },
  { type: 'row', fields: [{ name: 'inRow', type: 'text' }] },
  { type: 'collapsible', fields: [{ name: 'inCollapsible', type: 'checkbox' }] },
  { type: 'group', fields: [{ name: 'inUnnamedGroup', type: 'date' }] },
  {
    type: 'tabs',
    tabs: [
      { label: 'Unnamed', fields: [{ name: 'inUnnamedTab', type: 'select' }] },
      { name: 'details', fields: [{ name: 'summary', type: 'text' }, { name: 'owner', type: 'relationship', relationTo: 'users' }] },
    ],
  },
  { name: 'shows', type: 'array', fields: [{ name: 'name', type: 'text' }, { name: 'playlist', type: 'relationship', relationTo: 'playlists' }] },
  {
    name: 'layout',
    type: 'blocks',
    blocks: [
      { slug: 'quote', fields: [{ name: 'text', type: 'text' }] },
      { slug: 'link', fields: [{ name: 'text', type: 'relationship', relationTo: 'pages' }, { name: 'label', type: 'text' }] },
    ],
  },
  { name: 'shared', type: 'blocks', blockReferences: ['banner'], blocks: [] },
  { name: 'missingShared', type: 'blocks', blockReferences: ['nowhere'], blocks: [] },
  { name: 'creator', type: 'relationship', relationTo: 'creators' },
  { name: 'related', type: 'relationship', relationTo: 'creators', hasMany: true },
  { name: 'image', type: 'upload', relationTo: 'media' },
  { name: 'either', type: 'relationship', relationTo: ['creators', 'videos'] },
  { name: 'notes', type: 'join', collection: 'notes', on: 'creator' },
  { name: 'computed', type: 'text', virtual: true },
  { name: 'data', type: 'json' },
  { name: 'label', type: 'ui' },
  { name: 'where', type: 'point' },
]
const ctx = { locales: ['en', 'es'], blocks: [{ slug: 'banner', fields: [{ name: 'heading', type: 'text' }] }] }
const kind = (path: string) => resolvePath(fields, path, ctx).kind

describe('query paths that stay on the record', () => {
  for (const path of [
    'id',
    'title',
    '-title',
    '+title',
    'claim',
    'claim.es',
    'meta',
    'meta.note',
    'meta.inner.deep',
    'meta__inner__deep',
    'inRow',
    'inCollapsible',
    'inUnnamedGroup',
    'inUnnamedTab',
    'details.summary',
    'details.owner',
    'shows',
    'shows.id',
    'shows.name',
    'shows__name',
    'shows.playlist',
    'layout.blockType',
    'layout.id',
    'layout.label',
    'layout.text',
    'shared.heading',
    'creator',
    'related',
    'image',
    'either.relationTo',
    'either.value',
    'data.anything.below',
    'where',
  ])
    it(`${path} is on the record`, () => expect(kind(path)).toBe('own'))
})

describe('query paths that go through a relationship or an upload', () => {
  for (const path of ['creator.shows.name', 'creator__shows__name', '-creator.syncNote', 'related.shows.name', 'image.alt', 'details.owner.email', 'shows.playlist.title']) it(`${path} goes off the record`, () => expect(kind(path)).toBe('crossing'))
  it('names the field it goes through and what comes after', () => {
    const answer = resolvePath(fields, 'creator.shows.name', ctx)
    expect(answer.kind === 'crossing' && answer.field.name).toBe('creator')
    expect(answer.kind === 'crossing' && answer.rest).toEqual(['shows', 'name'])
  })
})

describe('query paths that are unknown', () => {
  for (const path of [
    '',
    ' ',
    'nothing',
    'Title',
    'title.more',
    'title.',
    '.title',
    'title..x',
    'claim.fr',
    'claim.es.more',
    'meta.missing',
    'shows.missing',
    'layout.text.title',
    'layout.missing',
    'missingShared.heading',
    'either.value.title',
    'either.title',
    'notes',
    'notes.title',
    'computed',
    'label',
    'meta.id',
  ])
    it(`${JSON.stringify(path)} is unknown`, () => expect(kind(path)).toBe('unknown'))
  it('a path that isn’t a string is unknown', () => expect(resolvePath(fields, 7 as never, ctx).kind).toBe('unknown'))
})

describe('path segments and the config context', () => {
  it('reads a sort sign and the double-underscore spelling', () => expect(segmentsOf('-a__b.c')).toEqual(['a', 'b', 'c']))
  it('takes locales and shared blocks from the config, and empty lists when it has none', () => {
    expect(pathContext({ localization: { localeCodes: ['en', 7] }, blocks: [{ slug: 'b' }] })).toEqual({ locales: ['en'], blocks: [{ slug: 'b' }] })
    expect(pathContext({ localization: false })).toEqual({ locales: [], blocks: [] })
    expect(pathContext(undefined)).toEqual({ locales: [], blocks: [] })
  })
})
