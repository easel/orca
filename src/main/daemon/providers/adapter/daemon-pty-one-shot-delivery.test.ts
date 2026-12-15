/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'

const TOKEN = 'one-shot-delivery-capability'

function deferredSubprocess(initialOutput = ''): {
  subprocess: SubprocessHandle
  emitData: (data: string) => void
  emitExit: (code: number) => void
} {
  let onDataCb: ((data: string) => void) | null = null
  let onExitCb: ((code: number) => void) | null = null
  return {
    subprocess: {
      pid: 44558,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill: () => onExitCb?.(0),
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: () => onExitCb?.(0),
      signal() {},
      onData(callback) {
        onDataCb = callback
        if (initialOutput.length > 0) {
          callback(initialOutput)
        }
      },
      onExit(callback) {
        onExitCb = callback
      },
      dispose() {}
    },
    emitData: (data) => onDataCb?.(data),
    emitExit: (code) => onExitCb?.(code)
  }
}

describe.skipIf(process.platform === 'win32')('one-shot completion delivery', () => {
  let dir: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter
  const exits: DaemonPtyRouterExitEvent[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function start(spawnSubprocess: () => SubprocessHandle): Promise<void> {
    exits.length = 0
    dir = mkdtempSync(join(tmpdir(), 'one-shot-delivery-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TOKEN,
      spawnSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TOKEN
    })
    adapter.onExit((event) => exits.push(event))
  }

  function clientOf(target: DaemonPtyAdapter): {
    request: (type: string, payload: unknown, ...rest: unknown[]) => Promise<unknown>
    onEvent: (listener: (event: unknown) => void) => () => void
  } {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests intercept DaemonClient.request and stream events.
    return (
      target as unknown as {
        client: {
          request: (type: string, payload: unknown, ...rest: unknown[]) => Promise<unknown>
          onEvent: (listener: (event: unknown) => void) => () => void
        }
      }
    ).client
  }

  function waitForExitFrame(code: number): { promise: Promise<void>; dispose: () => void } {
    const seen = Promise.withResolvers<void>()
    const dispose = clientOf(adapter).onEvent((raw) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: daemon stream frames are untyped JSON events.
      const event = raw as { event?: string; payload?: { code?: number } }
      if (event.event === 'exit' && event.payload?.code === code) {
        seen.resolve()
      }
    })
    return { promise: seen.promise, dispose }
  }

  it('delivers an early one-shot completion once, from the spawn result', async () => {
    const deferred = deferredSubprocess('head')
    await start(() => deferred.subprocess)
    const client = clientOf(adapter)
    const origRequest = client.request.bind(client)
    vi.spyOn(client, 'request').mockImplementation(async (type, payload, ...rest) => {
      const reply = await origRequest(type, payload, ...rest)
      if (type === 'createOrAttach') {
        const frame = waitForExitFrame(4)
        deferred.emitData('tail')
        deferred.emitExit(4)
        await frame.promise
        frame.dispose()
      }
      return reply
    })

    const result = await adapter.spawn({
      sessionId: 'early-one-shot',
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'printf headtail',
      isolateEnvironment: true
    })

    expect(exits).toEqual([])
    expect(result).toMatchObject({
      exitedBeforeSpawnReply: true,
      exitCode: 4,
      snapshot: 'headtail'
    })
  })

  it('delivers a settled one-shot completion once, from the exit listener', async () => {
    const deferred = deferredSubprocess()
    await start(() => deferred.subprocess)
    const result = await adapter.spawn({
      sessionId: 'settled-one-shot',
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'printf later',
      isolateEnvironment: true
    })
    expect(result.exitedBeforeSpawnReply).toBeUndefined()
    expect(exits).toEqual([])

    deferred.emitData('later')
    deferred.emitExit(2)
    await vi.waitFor(() => expect(exits).toHaveLength(1))
    expect(exits[0]).toMatchObject({ code: 2, oneShotOutput: 'later' })
    expect(exits).toHaveLength(1)
  })

  it('still notifies the exit listener for an ordinary terminal that exits during spawn', async () => {
    const deferred = deferredSubprocess()
    await start(() => deferred.subprocess)
    const client = clientOf(adapter)
    const origRequest = client.request.bind(client)
    vi.spyOn(client, 'request').mockImplementation(async (type, payload, ...rest) => {
      const reply = await origRequest(type, payload, ...rest)
      if (type === 'createOrAttach') {
        const frame = waitForExitFrame(0)
        deferred.emitExit(0)
        await frame.promise
        frame.dispose()
      }
      return reply
    })

    const result = await adapter.spawn({
      sessionId: 'ordinary-early-exit',
      cols: 80,
      rows: 24,
      cwd: dir
    })

    expect(exits.map((event) => event.code)).toEqual([0])
    expect(result.exitedBeforeSpawnReply).toBe(true)
  })

  it('keeps the exit listener as owner when an already-returned one-shot exits during reattach', async () => {
    const deferred = deferredSubprocess('kept')
    await start(() => deferred.subprocess)
    const spawned = await adapter.spawn({
      sessionId: 'reattach-one-shot',
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'printf kept',
      isolateEnvironment: true
    })
    expect(spawned.exitedBeforeSpawnReply).toBeUndefined()
    expect(exits).toEqual([])

    const client = clientOf(adapter)
    const origRequest = client.request.bind(client)
    vi.spyOn(client, 'request').mockImplementation(async (type, payload, ...rest) => {
      const reply = await origRequest(type, payload, ...rest)
      const attachOnly =
        typeof payload === 'object' &&
        payload !== null &&
        'attachOnly' in payload &&
        payload.attachOnly === true
      if (type === 'createOrAttach' && attachOnly) {
        const frame = waitForExitFrame(3)
        deferred.emitData('-more')
        deferred.emitExit(3)
        await frame.promise
        frame.dispose()
      }
      return reply
    })

    await expect(adapter.attach(spawned.id)).rejects.toThrow(SessionNotFoundError)
    expect(exits).toHaveLength(1)
    expect(exits[0]).toMatchObject({ code: 3, oneShotOutput: 'kept-more' })
  })

  it('keeps an early one-shot spawn frame within 16 KB', async () => {
    const head = 'FRAME_HEAD_'
    const tail = '_FRAME_TAIL'
    const full = `${head}${'m'.repeat(40_000)}${tail}`
    let onExitCb: ((code: number) => void) | null = null
    await start(() => ({
      pid: 44559,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill: () => onExitCb?.(0),
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: () => onExitCb?.(0),
      signal() {},
      onData(callback) {
        callback(full)
      },
      onExit(callback) {
        onExitCb = callback
        callback(9)
      },
      dispose() {}
    }))

    const result = await adapter.spawn({
      sessionId: 'bounded-one-shot',
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'printf big',
      isolateEnvironment: true
    })

    expect(exits).toEqual([])
    expect(typeof result.snapshot).toBe('string')
    const snapshot = result.snapshot
    if (typeof snapshot !== 'string') {
      return
    }
    expect(Buffer.byteLength(snapshot)).toBeLessThanOrEqual(16_384)
    expect(snapshot.startsWith(head)).toBe(true)
    expect(snapshot.endsWith(tail)).toBe(true)
    expect(snapshot).not.toBe(full)
  })
})
