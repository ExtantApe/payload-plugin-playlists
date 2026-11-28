import { access, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MongoInstance, MongoMemoryReplSet } from 'mongodb-memory-server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startMongo, stopHarness, stopMongo } from './harness.js'

// A start that fails leaves nothing behind. The temp folder points at one made for each test, so whatever is left in it
// came from that test, whatever else is using the machine's temp folder.
//
// No test here launches a mongod that is meant to fail. A real one on a taken port leaves a socket in /tmp, and after
// "address already in use" the library stops the instance in the background, which can send `shutdown` to whatever
// holds that port (mongodb-memory-server-core 11.3.0, lib/util/MongoInstance.js, the instanceError listener in the
// constructor and `stop`). So a taken port is faked before any process starts.

let root: string | undefined
let tmpBefore: { value: string | undefined } | undefined

beforeEach(async () => {
  root = undefined
  tmpBefore = undefined
  root = await mkdtemp(join(tmpdir(), 'harness-start-'))
  tmpBefore = { value: process.env.TMPDIR }
  process.env.TMPDIR = root
  expect(tmpdir()).toBe(root)
})
afterEach(async () => {
  vi.restoreAllMocks()
  try {
    await stopMongo()
  } finally {
    if (tmpBefore) {
      if (tmpBefore.value === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = tmpBefore.value
    }
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

const left = () => readdir(root!)

/**
 * The first `times` launches fail the way a taken port does, before mongod is spawned, so there is no process, socket
 * or background stop. The message is the library's own: `Port "${this.instanceOpts.port}" already in use`, emitted
 * when mongod prints "address already in use" (mongodb-memory-server-core 11.3.0, lib/util/MongoInstance.js,
 * `stdoutHandler`). Later launches are real.
 */
function loseThePort(times = Infinity) {
  const real = MongoInstance.prototype.start
  let launches = 0
  return vi.spyOn(MongoInstance.prototype, 'start').mockImplementation(function (this: MongoInstance) {
    return ++launches <= times ? Promise.reject(new Error(`Port "${this.instanceOpts.port}" already in use`)) : real.call(this)
  })
}

describe('starting the test database', () => {
  it('tries again when the port was taken, and nothing is left after the stop', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const launches = loseThePort(1)
    const mongo = await startMongo()
    expect(mongo.state).toBe('running')
    expect(launches).toHaveBeenCalledTimes(2)
    await stopMongo()
    expect(await left()).toEqual([])
  })

  it('gives up after three taken ports, says why, and leaves no data folder', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const launches = loseThePort()
    await expect(startMongo()).rejects.toThrow(/Port "\d+" already in use/)
    expect(await left()).toEqual([])
    expect(launches).toHaveBeenCalledTimes(3)
  })

  it('does not try again after any other error, and a failing cleanup does not hide it', async () => {
    const launches = vi.spyOn(MongoInstance.prototype, 'start').mockRejectedValue(new Error('A made-up start failure.'))
    vi.spyOn(MongoMemoryReplSet.prototype, 'cleanup').mockRejectedValue(new Error('A made-up cleanup failure.'))
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(startMongo()).rejects.toThrow('A made-up start failure.')
    expect(launches).toHaveBeenCalledTimes(1)
    expect(warned.mock.calls.flat().join(' ')).toContain('A made-up cleanup failure.')
    expect(await left()).toEqual([])
  })

  it('starts afresh after a failed start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(MongoInstance.prototype, 'start').mockRejectedValueOnce(new Error('A made-up start failure.'))
    await expect(startMongo()).rejects.toThrow('A made-up start failure.')
    expect((await startMongo()).state).toBe('running')
    await stopMongo()
    expect(await left()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('gives mongod no Unix socket, so a launch that fails for real leaves none in /tmp', async () => {
    const mongo = await startMongo()
    const port = mongo.servers[0]!.instanceInfo!.port
    await expect(access(`/tmp/mongodb-${port}.sock`)).rejects.toThrow(/ENOENT/)
  })

  it('stops the database after a failed setup, with no Payload or one that fails to close', async () => {
    const mongo = await startMongo()
    await stopHarness(undefined)
    expect(mongo.state).toBe('stopped')
    const second = await startMongo()
    const broken = { destroy: () => Promise.reject(new Error('A made-up close failure.')) }
    await expect(stopHarness(broken as never)).rejects.toThrow('A made-up close failure.')
    expect(second.state).toBe('stopped')
    expect(await left()).toEqual([])
  })
})
