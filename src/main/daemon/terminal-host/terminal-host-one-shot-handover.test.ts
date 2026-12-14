import '../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonServer } from '../server/daemon-server'
import { getDaemonSocketPath } from '../launch/daemon-spawner'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from '../providers/adapter/daemon-pty-adapter'
import { exportTerminalHostHandover } from './terminal-host-handover'
import { isOneShotSession } from './terminal-host-session-publish'

const TOKEN = 'one-shot-handover-capability'

function liveSubprocess(): SubprocessHandle {
  return {
    pid: 44559,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill() {},
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill() {},
    signal() {},
    onData() {},
    onExit() {},
    dispose() {}
  }
}

describe.skipIf(process.platform === 'win32')('one-shot live handover', () => {
  let dir: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter

  afterEach(async () => {
    adapter?.dispose()
    await server?.shutdown()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function start(): Promise<void> {
    dir = mkdtempSync(join(tmpdir(), 'one-shot-handover-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TOKEN,
      spawnSubprocess: liveSubprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      oneShotIsolationAuthToken: TOKEN
    })
  }

  it('refuses handover of a live one-shot session and keeps its accumulator identity', async () => {
    await start()
    const spawned = await adapter.spawn({
      sessionId: 'handover-one-shot',
      cols: 80,
      rows: 24,
      cwd: dir,
      oneShotCommand: 'printf stay',
      isolateEnvironment: true
    })
    const access = server.host.getHandoverAccess()
    const session = access.sessions.get(spawned.id)
    expect(session?.isAlive).toBe(true)
    expect(session ? isOneShotSession(session) : false).toBe(true)

    const result = await exportTerminalHostHandover(access, dir)
    expect(result).toEqual({ ok: false, reason: 'one_shot_session' })
    const kept = access.sessions.get(spawned.id)
    expect(kept?.isAlive).toBe(true)
    expect(kept ? isOneShotSession(kept) : false).toBe(true)
  })

  it('keeps the ordinary handover refusal for a live non-one-shot session', async () => {
    await start()
    const spawned = await adapter.spawn({
      sessionId: 'handover-ordinary',
      cols: 80,
      rows: 24,
      cwd: dir
    })
    const access = server.host.getHandoverAccess()
    const session = access.sessions.get(spawned.id)
    expect(session?.isAlive).toBe(true)
    expect(session ? isOneShotSession(session) : false).toBe(false)

    const result = await exportTerminalHostHandover(access, dir)
    expect(result).toEqual({ ok: false, reason: 'detached_rust_host_inactive' })
    expect(access.sessions.get(spawned.id)?.isAlive).toBe(true)
  })
})
