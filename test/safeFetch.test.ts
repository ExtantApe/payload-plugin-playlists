import { describe, expect, it } from 'vitest'

import { artworkFromRss, coverHostAllowed, feedArtwork, imageType, FEED_BYTES } from '../src/covers.js'
import { robotsAllow, robotsGate, robotsRules, ruleMatches, ROBOTS_AGENT } from '../src/robots.js'
import { isPublicAddress, isVideoThumbnail, makeSafeGet, safeUrl, showCover } from '../src/index.js'
import { publicLookup } from '../src/safeFetch.js'
import { fakeHttps, PNG } from './fakeHttps.js'
import { networkCalls } from './setup.js'

// The reader for show feeds and covers, on a made-up transport and resolver: which links it opens, which addresses it
// connects to, and where it stops reading. Made-up hosts only; nothing here touches the network.

describe('which addresses are public', () => {
  it('loopback, private, link-local, shared, documentation, multicast and reserved ranges are not', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '192.0.2.1', '198.51.100.7', '203.0.113.9', '198.18.0.1', '224.0.0.1', '255.255.255.255']) expect(isPublicAddress(a), a).toBe(false)
    for (const a of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1', '64:ff9b::a00:1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:a00:1', '::ffff:c0a8:101']) expect(isPublicAddress(a), a).toBe(false)
    for (const a of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946']) expect(isPublicAddress(a), a).toBe(true)
    for (const a of ['', 'example.test', '999.1.1.1', '10.0.0']) expect(isPublicAddress(a), a).toBe(false)
  })

  it('an IPv6 address that carries an IPv4 one is refused, whatever it carries', () => {
    const forms: [string, string][] = [
      ['compatible ::a.b.c.d', '::93.184.216.34'],
      ['compatible, private', '::10.0.0.1'],
      ['6to4 2002::/16', '2002:5db8:d822::1'],
      ['6to4, private inside', '2002:a00:1::1'],
      ['local translation 64:ff9b:1::/48', '64:ff9b:1::a00:1'],
      ['mapped ::ffff:0:0/96', '::ffff:93.184.216.34'],
      ['mapped, hex', '::ffff:5db8:d822'],
      ['translated ::ffff:0:0:0/96', '::ffff:0:a00:1'],
      ['site-local fec0::/10', 'fec0::1'],
      ['site-local, top of range', 'feff::1'],
      ['Teredo 2001::/32', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
    ]
    for (const [label, a] of forms) expect(isPublicAddress(a), label).toBe(false)
    // Neighbors of those ranges that are public stay public.
    for (const a of ['2001:4860:4860::8888', '2003::1', '64:ff9b:2::1']) expect(isPublicAddress(a), a).toBe(true)
  })

  it('a link is opened only when it is https, on the default port, with no credentials, and not a local name or address, with or without dots at the end of the name', () => {
    for (const ok of ['https://feeds.example.test/show.xml', 'https://feeds.example.test:443/a?b=c', ' https://covers.example.test/a.png ', 'https://feeds.example.test./show.xml', 'https://8.8.8.8/a', 'https://[2001:4860:4860::8888]/a', 'https://example.arpa.test/a'])
      expect(safeUrl(ok)?.protocol, ok).toBe('https:')
    for (const no of [
      'https://feeds/show.xml',
      'https://feeds./show.xml',
      'https://NAS/a',
      'https://localhost.localdomain/a',
      'https://localhost.localdomain./a',
      'https://home.arpa/a',
      'https://router.home.arpa/a',
      'https://Router.Home.Arpa./a',
      'http://feeds.example.test/show.xml',
      'ftp://feeds.example.test/a',
      'file:///etc/hosts',
      'data:image/png;base64,AAAA',
      'https://user:secret@feeds.example.test/a',
      'https://user@feeds.example.test/a',
      'https://feeds.example.test:8443/a',
      'https://localhost/a',
      'https://made-up.localhost/a',
      'https://printer.local/a',
      'https://db.internal/a',
      'https://localhost./a',
      'https://localhost../a',
      'https://made-up.localhost./a',
      'https://printer.local./a',
      'https://db.internal./a',
      'https://DB.Internal.../a',
      'https://127.0.0.1./a',
      'https://./a',
      'https://127.0.0.1/a',
      'https://10.0.0.8/a',
      'https://169.254.169.254/latest',
      'https://[::1]/a',
      'https://[fd00::1]/a',
      'https://[::ffff:10.0.0.1]/a',
      'not a link',
      '',
      null,
      42,
      { href: 'https://feeds.example.test' },
    ])
      expect(safeUrl(no), String(no)).toBeNull()
  })

  it('the connection’s lookup refuses a name when any of its addresses is not public, and passes the rest through', async () => {
    const run = (addresses: string[], all = false) =>
      new Promise<{ err: unknown; address: unknown }>((done) =>
        publicLookup((_h, _o, cb) => cb(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))))('feeds.example.test', { all }, (err, address) => done({ err, address })),
      )
    expect(await run(['93.184.216.34'])).toEqual({ err: null, address: '93.184.216.34' })
    expect((await run(['93.184.216.34', '8.8.8.8'], true)).address).toHaveLength(2)
    for (const list of [['10.0.0.5'], ['93.184.216.34', '127.0.0.1'], ['::1'], ['fe80::1', '93.184.216.34'], []]) expect((await run(list)).err, list.join()).toMatchObject({ code: 'EPRIVATE' })
    const failed = await new Promise<unknown>((done) => publicLookup((_h, _o, cb) => cb(Object.assign(new Error('made-up failure'), { code: 'ENOTFOUND' }), []))('feeds.example.test', {}, (err) => done(err)))
    expect(failed).toMatchObject({ code: 'ENOTFOUND' })
  })
})

describe('one read', () => {
  const URL_OK = 'https://covers.example.test/art.png'
  const setup = () => {
    const net = fakeHttps()
    return { net, get: makeSafeGet(net.deps) }
  }

  it('a 200 within the limits is read whole, with its type, under the plugin’s own generic client name', async () => {
    const { net, get } = setup()
    net.answer(URL_OK, { type: 'image/png; charset=binary', body: PNG, chunks: 3 })
    const res = await get(URL_OK, { maxBytes: 1000 })
    expect(res?.contentType).toBe('image/png')
    expect(res?.data.equals(PNG)).toBe(true)
    expect(net.requests).toHaveLength(1)
    expect(net.requests[0]).toMatchObject({ connected: true, userAgent: 'payload-plugin-playlists' })
  })

  it('a link the rules refuse never reaches the transport', async () => {
    const { net, get } = setup()
    for (const url of ['http://covers.example.test/art.png', 'https://10.0.0.5/art.png', 'https://localhost/art.png', 'https://a:b@covers.example.test/art.png', 'https://covers.example.test:444/art.png', 'nope']) expect(await get(url, { maxBytes: 1000 }), url).toBeNull()
    expect(await get(URL_OK, { maxBytes: 0 })).toBeNull()
    expect(await get(URL_OK, { maxBytes: 1000, timeoutMs: 0 })).toBeNull()
    expect(net.requests).toHaveLength(0)
  })

  it('a name that resolves to a private address is refused before any connection, and the request is closed', async () => {
    const { net, get } = setup()
    net.answer('https://inside.example.test/art.png', { type: 'image/png', body: PNG })
    for (const addresses of [['10.0.0.5'], ['93.184.216.34', '192.168.1.9'], ['::1'], ['169.254.169.254']]) {
      net.reset()
      net.name('inside.example.test', addresses)
      expect(await get('https://inside.example.test/art.png', { maxBytes: 1000 }), addresses.join()).toBeNull()
      expect(net.requests[0]).toMatchObject({ connected: false, destroyed: true })
    }
  })

  it('a redirect is never followed, and any other answer but a 200 is refused', async () => {
    const { net, get } = setup()
    net.answer('https://elsewhere.example.test/art.png', { type: 'image/png', body: PNG })
    for (const status of [301, 302, 303, 307, 308, 204, 206, 404, 500]) {
      net.reset()
      net.answer(URL_OK, { status, type: 'image/png', body: PNG, headers: { location: 'https://elsewhere.example.test/art.png' } })
      expect(await get(URL_OK, { maxBytes: 1000 }), String(status)).toBeNull()
      expect(net.requests.map((r) => r.url)).toEqual([URL_OK])
    }
  })

  it('a body over the cap is refused by its declared length, and again as it arrives when no length is declared', async () => {
    const { net, get } = setup()
    const big = Buffer.alloc(2000, 1)
    net.answer(URL_OK, { type: 'image/png', body: big })
    expect(await get(URL_OK, { maxBytes: 1999 })).toBeNull()
    expect((await get(URL_OK, { maxBytes: 2000 }))?.data.length).toBe(2000)
    net.reset()
    net.answer(URL_OK, { type: 'image/png', body: big, noLength: true, chunks: 10 })
    expect(await get(URL_OK, { maxBytes: 1999 })).toBeNull()
    expect(net.requests[0]!.destroyed).toBe(true)
    net.answer(URL_OK, { type: 'image/png', body: '' })
    expect(await get(URL_OK, { maxBytes: 10 })).toBeNull()
  })

  it('a type the caller doesn’t accept is refused, and a read that never answers stops at its time limit', async () => {
    const { net, get } = setup()
    net.answer(URL_OK, { type: 'text/html', body: '<html>made-up</html>' })
    expect(await get(URL_OK, { maxBytes: 1000, accept: (t) => t === 'application/json' })).toBeNull()
    expect((await get(URL_OK, { maxBytes: 1000, accept: (t) => t === 'text/html' }))?.contentType).toBe('text/html')
    net.reset()
    net.answer(URL_OK, { hang: true })
    const started = Date.now()
    expect(await get(URL_OK, { maxBytes: 1000, timeoutMs: 40 })).toBeNull()
    expect(Date.now() - started).toBeLessThan(2000)
    expect(net.requests[0]!.destroyed).toBe(true)
  })

  it('a transport that throws is a refusal, never an error', async () => {
    const get = makeSafeGet({
      request: (() => {
        throw new Error('made-up transport failure')
      }) as never,
    })
    expect(await get(URL_OK, { maxBytes: 1000 })).toBeNull()
    expect(networkCalls).toEqual([])
  })
})

describe('covers and feeds', () => {
  it('an image is known by its first bytes, whatever it was called', () => {
    expect(imageType(PNG)).toBe('image/png')
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg')
    expect(imageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))).toBe('image/webp')
    for (const not of ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', '<html>made-up</html>', 'GIF89a made-up', '', 'RIFF1234WAVE']) expect(imageType(Buffer.from(not)), not).toBeNull()
  })

  it('a show’s cover on YouTube is never an episode’s video thumbnail, and never another host', () => {
    expect(showCover('https://yt3.googleusercontent.com/made-up-cover')).toBe('https://yt3.googleusercontent.com/made-up-cover')
    for (const thumb of ['https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg', 'https://i.ytimg.com/vi_webp/abcDEF12345/hq.webp', 'https://i.ytimg.com/an_webp/abcDEF12345/a.webp']) {
      expect(isVideoThumbnail(thumb), thumb).toBe(true)
      expect(showCover(thumb), thumb).toBeNull()
    }
    for (const no of ['https://covers.example.test/a.png', 'http://yt3.ggpht.com/a', '', null, undefined]) expect(showCover(no), String(no)).toBeNull()
  })

  it('cover hosts: only the listed ones, https only, and a star for any', () => {
    expect(coverHostAllowed('https://covers.example.test/a.png', ['covers.example.test'])).toBe(true)
    expect(coverHostAllowed('https://COVERS.example.test/a.png', ['covers.example.test'])).toBe(true)
    expect(coverHostAllowed('https://other.example.test/a.png', ['covers.example.test'])).toBe(false)
    expect(coverHostAllowed('https://sub.covers.example.test/a.png', ['covers.example.test'])).toBe(false)
    expect(coverHostAllowed('http://covers.example.test/a.png', ['covers.example.test', '*'])).toBe(false)
    expect(coverHostAllowed('https://other.example.test/a.png', ['*'])).toBe(true)
    expect(coverHostAllowed('nope', ['*'])).toBe(false)
  })

  it('a feed’s artwork is the channel’s own, never an episode’s', () => {
    expect(artworkFromRss('<rss><channel><title>Made-up</title><itunes:image href="https://covers.example.test/a.png?x=1&amp;y=2"/><item><itunes:image href="https://covers.example.test/episode.png"/></item></channel></rss>')).toBe('https://covers.example.test/a.png?x=1&y=2')
    expect(artworkFromRss('<rss><channel><image><url><![CDATA[https://covers.example.test/b.png]]></url></image></channel></rss>')).toBe('https://covers.example.test/b.png')
    expect(artworkFromRss('<rss><channel><title>Made-up</title><item><itunes:image href="https://covers.example.test/episode.png"/></item></channel></rss>')).toBeNull()
    expect(artworkFromRss('')).toBeNull()
    // Upper case, single quotes, spaces around the equals sign, and the first tag with an href.
    expect(artworkFromRss("<RSS><CHANNEL><ITUNES:IMAGE/><itunes:image HREF = 'https://covers.example.test/c.png'/></CHANNEL></RSS>")).toBe('https://covers.example.test/c.png')
    expect(artworkFromRss('<rss><channel><itunes:imagery href="https://covers.example.test/no.png"/><items/><image><title>x</title><url> https://covers.example.test/d.png </url></image><item></item></channel></rss>')).toBe('https://covers.example.test/d.png')
    expect(artworkFromRss('<rss><channel><itunes:image xhref="https://covers.example.test/no.png"/><image><url>https://covers.example.test/e.png')).toBeNull()
  })

  it('a feed of the largest size, however it’s malformed, is read in well under a second', () => {
    const fill = (piece: string) => piece.repeat(Math.ceil(FEED_BYTES / piece.length)).slice(0, FEED_BYTES)
    const feeds = [
      fill('<itunes:image '),
      fill('<itunes:image href='),
      fill('<itunes:image href="'),
      `<itunes:image ${fill(' href=')}`,
      fill('<image>'),
      fill('<image><url>'),
      `<image>${fill('<url>')}</image>`,
      fill('<item'),
      fill('<'),
    ]
    for (const feed of feeds) {
      const started = performance.now()
      expect(artworkFromRss(feed)).toBeNull()
      expect(performance.now() - started, feed.slice(0, 20)).toBeLessThan(250)
    }
  })

  it('a feed is read within its own cap, a directory page through the directory’s lookup, and a failure gives nothing', async () => {
    const net = fakeHttps()
    const get = makeSafeGet(net.deps)
    const feed = 'https://feeds.example.test/show.xml'
    net.answer(feed, { type: 'application/rss+xml', body: '<rss><channel><itunes:image href="https://covers.example.test/a.png"/></channel></rss>' })
    expect(await feedArtwork(feed, get, ['*'])).toBe('https://covers.example.test/a.png')
    net.answer(feed, { type: 'application/rss+xml', body: Buffer.alloc(FEED_BYTES + 1, 0x20) })
    expect(await feedArtwork(feed, get, ['*'])).toBeNull()
    net.answer(feed, { status: 302, headers: { location: 'https://elsewhere.example.test/show.xml' } })
    expect(await feedArtwork(feed, get, ['*'])).toBeNull()
    expect(await feedArtwork('http://feeds.example.test/show.xml', get, ['*'])).toBeNull()

    const lookup = 'https://itunes.apple.com/lookup?id=1234567890&entity=podcast'
    net.reset()
    net.answer(lookup, { type: 'text/javascript; charset=utf-8', body: JSON.stringify({ results: [{ artworkUrl600: 'https://covers.example.test/dir.png' }] }) })
    expect(await feedArtwork('https://podcasts.apple.com/us/podcast/made-up-show/id1234567890', get, ['*'])).toBe('https://covers.example.test/dir.png')
    expect(net.requests.map((r) => r.url)).toEqual([lookup])
    net.answer(lookup, { type: 'text/html', body: '<html>made-up</html>' })
    expect(await feedArtwork('https://podcasts.apple.com/us/podcast/made-up-show/id1234567890', get, ['*'])).toBeNull()
    net.answer(lookup, { type: 'application/json', body: 'not json' })
    expect(await feedArtwork('https://podcasts.apple.com/us/podcast/made-up-show/id1234567890', get, ['*'])).toBeNull()
  })
})

describe('the hosts a show may read from', () => {
  it('a feed or directory page is read only when its host is in coverHosts', async () => {
    const net = fakeHttps()
    const get = makeSafeGet(net.deps)
    const feed = 'https://feeds.example.test/show.xml'
    net.answer(feed, { type: 'application/rss+xml', body: '<rss><channel><itunes:image href="https://covers.example.test/a.png"/></channel></rss>' })
    expect(await feedArtwork(feed, get, ['covers.example.test'])).toBeNull()
    expect(await feedArtwork('https://podcasts.apple.com/us/podcast/made-up-show/id1234567890', get, ['feeds.example.test'])).toBeNull()
    expect(net.requests).toHaveLength(0)
    expect(await feedArtwork(feed, get, ['feeds.example.test'])).toBe('https://covers.example.test/a.png')
  })
})

describe('robots.txt', () => {
  it('the group for this reader wins over *, the longest rule wins, Allow wins a tie, and * and $ match', () => {
    const text = 'User-agent: *\nDisallow: /\n\nUser-agent: other-bot\nUser-agent: ' + ROBOTS_AGENT + '\nDisallow: /private\nAllow: /private/covers/\nDisallow: /*.xml$\n# a comment\nDisallow:\n'
    const rules = robotsRules(text)
    expect(rules).toHaveLength(3)
    expect(robotsAllow(rules, '/art.png')).toBe(true)
    expect(robotsAllow(rules, '/private/a.png')).toBe(false)
    expect(robotsAllow(rules, '/private/covers/a.png')).toBe(true)
    expect(robotsAllow(rules, '/feeds/show.xml')).toBe(false)
    expect(robotsAllow(rules, '/feeds/show.xml?x=1')).toBe(true)
    expect(robotsAllow(robotsRules(text, 'someone-else'), '/art.png')).toBe(false)
    expect(robotsAllow([{ allow: false, path: '/a' }, { allow: true, path: '/a' }], '/a')).toBe(true)
    expect(robotsAllow([], '/anything')).toBe(true)
    expect(ruleMatches('/a*b*c$', '/axxbyyc')).toBe(true)
    expect(ruleMatches('/a*b*c$', '/axxbyycd')).toBe(false)
    expect(ruleMatches('/*', '/')).toBe(true)
  })

  it('a long rule on a long path stays fast', () => {
    const started = Date.now()
    const rule = [{ allow: false, path: `/${'*a'.repeat(200)}$` }]
    expect(robotsAllow(rule, `/${'a'.repeat(20_000)}b`)).toBe(true)
    expect(robotsAllow(rule, `/${'ab'.repeat(10_000)}a`)).toBe(false)
    expect(Date.now() - started).toBeLessThan(500)
  })

  const URL_OK = 'https://covers.example.test/art.png'
  const ROBOTS = 'https://covers.example.test/robots.txt'
  const setup = () => {
    const net = fakeHttps()
    net.answer(URL_OK, { type: 'image/png', body: PNG })
    return { net, get: robotsGate(makeSafeGet(net.deps)) }
  }

  it('a 404 or 410 allows, an empty file allows, and a Disallow refuses before the read', async () => {
    for (const answer of [{ status: 404 }, { status: 410 }, { type: 'text/plain', body: '' }, { type: 'text/plain', body: 'User-agent: *\nDisallow: /private' }]) {
      const { net, get } = setup()
      net.answer(ROBOTS, answer)
      expect((await get(URL_OK, { maxBytes: 1000 }))?.data.equals(PNG), JSON.stringify(answer)).toBe(true)
    }
    const { net, get } = setup()
    net.answer(ROBOTS, { type: 'text/plain', body: 'User-agent: *\nDisallow: /art' })
    expect(await get(URL_OK, { maxBytes: 1000 })).toBeNull()
    expect(net.requests.map((r) => r.url)).toEqual([ROBOTS])
  })

  it('a 5xx, another 4xx, a redirect, a time-out, a private address or a file over the cap refuses the host for the run', async () => {
    const cases: [string, (net: ReturnType<typeof fakeHttps>) => void][] = [
      ['500', (net) => net.answer(ROBOTS, { status: 500 })],
      ['503', (net) => net.answer(ROBOTS, { status: 503 })],
      ['403', (net) => net.answer(ROBOTS, { status: 403 })],
      ['redirect', (net) => net.answer(ROBOTS, { status: 301, headers: { location: 'https://elsewhere.example.test/robots.txt' } })],
      ['time-out', (net) => net.answer(ROBOTS, { hang: true })],
      ['private', (net) => net.name('covers.example.test', ['10.0.0.7'])],
      ['too big', (net) => net.answer(ROBOTS, { type: 'text/plain', body: Buffer.alloc(512 * 1024 + 1, 0x20), noLength: true, chunks: 8 })],
    ]
    for (const [label, arrange] of cases) {
      const net = fakeHttps()
      net.answer(URL_OK, { type: 'image/png', body: PNG })
      arrange(net)
      const base = makeSafeGet(net.deps)
      // The time-out case would wait 5 seconds; the gate passes the caller's own limits only to the guarded read, so
      // a short one is set on the reader here.
      const get = robotsGate(label === 'time-out' ? (url, o) => base(url, { ...o, timeoutMs: 40 }) : base)
      expect(await get(URL_OK, { maxBytes: 1000 }), label).toBeNull()
      expect(await get('https://covers.example.test/other.png', { maxBytes: 1000 }), label).toBeNull()
      expect(net.requests.filter((r) => r.url === ROBOTS).length, label).toBeLessThanOrEqual(1)
      expect(net.requests.some((r) => r.url !== ROBOTS && r.connected), label).toBe(false)
    }
  })
})

