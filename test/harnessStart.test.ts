import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MongoInstance, MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startMongo, stopHarness, stopMongo } from './harness.js'

// A start that fails leaves nothing behind. The temp folder points at one made for each test, so whatever is left in it
// came from that test, whatever else is using the machine's temp folder.

let root: string
let tmpBefore: string | undefined
let occupier: Server | null = null

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-start-'))
  tmpBefore = process.env.TMPDIR
  process.env.TMPDIR = root
  expect(tmpdir()).toBe(root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  try {
    await stopMongo()
  } finally {
    if (occupier) await new Promise((done) => occupier!.close(done))
    occupier = null
    if (tmpBefore === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = tmpBefore
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

/** Holds a port on 127.0.0.1 and hangs up on whoever connects. */
async function takenPort() {
  occupier = createServer((socket) => socket.destroy())
  await new Promise<void>((done, fail) => occupier!.once('error', fail).listen(0, '127.0.0.1', done))
  return (occupier.address() as AddressInfo).port
}

/**
 * The library picks a free port and mongod binds it later. This is another process taking it in between: the first
 * `times` picks get a port that's already held.
 */
async function loseThePort(times = Infinity) {
  const port = await takenPort()
  const proto = MongoMemoryServer.prototype as unknown as { getNewPort: (p?: number) => Promise<number> }
  const real = proto.getNewPort
  let picks = 0
  return vi.spyOn(proto, 'getNewPort').mockImplementation(function (this: unknown, p) {
    return ++picks <= times ? Promise.resolve(port) : real.call(this, p)
  })
}

describe('starting the test database', () => {
  it('tries again when the port was taken, and nothing is left after the stop', async () => {
    const picks = await loseThePort(1)
    const mongo = await startMongo()
    expect(mongo.state).toBe('running')
    expect(picks).toHaveBeenCalledTimes(2)
    await stopMongo()
    expect(await readdir(root)).toEqual([])
  })

  it('gives up after three taken ports, says why, and leaves nothing', async () => {
    const picks = await loseThePort()
    await expect(startMongo()).rejects.toThrow(/Port "\d+" already in use/)
    expect(picks).toHaveBeenCalledTimes(3)
    expect(await readdir(root)).toEqual([])
  })

  it('does not try again after any other error, and a failing cleanup does not hide it', async () => {
    const launches = vi.spyOn(MongoInstance.prototype, 'start').mockRejectedValue(new Error('A made-up start failure.'))
    vi.spyOn(MongoMemoryReplSet.prototype, 'cleanup').mockRejectedValue(new Error('A made-up cleanup failure.'))
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(startMongo()).rejects.toThrow('A made-up start failure.')
    expect(launches).toHaveBeenCalledTimes(1)
    expect(warned.mock.calls.flat().join(' ')).toContain('A made-up cleanup failure.')
    expect(await readdir(root)).toEqual([])
  })

  it('starts afresh after a failed start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(MongoInstance.prototype, 'start').mockRejectedValueOnce(new Error('A made-up start failure.'))
    await expect(startMongo()).rejects.toThrow('A made-up start failure.')
    expect((await startMongo()).state).toBe('running')
    await stopMongo()
    expect(await readdir(root)).toEqual([])
  })

  it('stops the database after a failed setup, with no Payload or one that fails to close', async () => {
    const mongo = await startMongo()
    await stopHarness(undefined)
    expect(mongo.state).toBe('stopped')
    const second = await startMongo()
    const broken = { destroy: () => Promise.reject(new Error('A made-up close failure.')) }
    await expect(stopHarness(broken as never)).rejects.toThrow('A made-up close failure.')
    expect(second.state).toBe('stopped')
    expect(await readdir(root)).toEqual([])
  })
})
