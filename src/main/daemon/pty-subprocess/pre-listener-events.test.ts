import { describe, expect, it } from 'vitest'
import type * as pty from 'node-pty'
import {
  PENDING_PRE_LISTENER_DATA_MAX_CHARS,
  PtyPreListenerEvents
} from './pre-listener-events'
import { createDaemonPtySubprocessHandle } from './subprocess-handle'

const OVER_CAP = PENDING_PRE_LISTENER_DATA_MAX_CHARS + 64

function replay(events: PtyPreListenerEvents, chunks: readonly string[]): string {
  for (const chunk of chunks) {
    events.acceptData(chunk)
  }
  let replayed = ''
  events.onData((data) => {
    replayed += data
  })
  return replayed
}

function fakePty(chunk: string): pty.IPty {
  const proc = {
    pid: 424242,
    onData(cb: (data: string) => void) {
      cb(chunk)
      return { dispose() {} }
    },
    onExit() {
      return { dispose() {} }
    },
    kill() {},
    resize() {},
    write() {},
    pause() {},
    resume() {},
    clear() {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handle only subscribes and replays this fake during construction.
  return proc as unknown as pty.IPty
}

function replayHandle(retainStartupOutput: boolean, chunk: string): string {
  const handle = createDaemonPtySubprocessHandle({
    process: fakePty(chunk),
    shellPath: '/bin/sh',
    spawnCwd: '/tmp',
    env: {},
    startupCommandDeliveredInShellArgs: retainStartupOutput,
    reportsChildExitStatus: retainStartupOutput,
    sessionId: 'one-shot-prefix',
    startupAgentRecognition: null,
    ...(retainStartupOutput ? { retainStartupOutput: true } : {})
  })
  let replayed = ''
  try {
    handle.onData((data) => {
      replayed += data
    })
  } finally {
    handle.dispose()
  }
  return replayed
}

describe('PtyPreListenerEvents startup prefix', () => {
  it('drops an ordinary prefix larger than the pre-listener cap', () => {
    const events = new PtyPreListenerEvents()
    const oversized = 'o'.repeat(OVER_CAP)
    expect(replay(events, [oversized])).toBe('')
    const kept = 'k'
    const dropped = 'd'.repeat(PENDING_PRE_LISTENER_DATA_MAX_CHARS)
    expect(replay(new PtyPreListenerEvents(), [dropped, kept])).toBe(kept)
  })

  it('keeps a one-shot startup prefix larger than the pre-listener cap', () => {
    const oversized = `head-${'x'.repeat(OVER_CAP)}-tail`
    expect(replay(new PtyPreListenerEvents(true), [oversized])).toBe(oversized)
    expect(replayHandle(true, oversized)).toBe(oversized)
    expect(replayHandle(false, oversized)).toBe('')
  })
})
