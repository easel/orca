import { statSync, readFileSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { SubprocessHandle } from '../../daemon/sessions/session-subprocess-handle'
import {
  USER_BASH_CONTEXT_MAX_BYTES,
  capUserBashOutput
} from '../../../shared/native-chat/user-bash/user-bash-limits'
import { writeUserBashSpill } from './user-bash-spill'
import { attachUserBashCapture } from './user-bash-capture'
import {
  createBoundedOneShotCapture,
  wrapOneShotSubprocess
} from '../../daemon/terminal-host/one-shot-output-capture'

const spills: string[] = []

afterEach(() => {
  for (const path of spills.splice(0)) {
    rmSync(path, { force: true })
  }
})

describe('capUserBashOutput', () => {
  it('keeps a short command output whole', () => {
    const capped = capUserBashOutput('ok')
    expect(capped).toMatchObject({ head: 'ok', byteLength: 2, truncated: false })
    expect(capped.digest).toHaveLength(64)
  })

  it('keeps the head and tail of output past 16 KB', () => {
    const text = `HEAD${'x'.repeat(20_000)}TAIL`
    const capped = capUserBashOutput(text)
    expect(capped.truncated).toBe(true)
    expect(capped.byteLength).toBe(Buffer.byteLength(text))
    expect(capped.byteLength).toBeGreaterThan(Buffer.byteLength(capped.head))
    expect(Buffer.byteLength(capped.head)).toBeLessThanOrEqual(USER_BASH_CONTEXT_MAX_BYTES)
    expect(capped.head.startsWith('HEAD')).toBe(true)
    expect(capped.head.endsWith('TAIL')).toBe(true)
    expect(capped.head).not.toBe(text)
  })
})

describe('writeUserBashSpill', () => {
  it('creates the spill file with mode 0600', async () => {
    const path = await writeUserBashSpill('secret-output')
    spills.push(path)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toBe('secret-output')
  })
})

describe('bounded one-shot capture', () => {
  it('replays short output exactly and drops the middle past 16 KB', () => {
    const exact = createBoundedOneShotCapture()
    exact.push('head')
    exact.push('')
    exact.push('tail')
    expect(exact.frameText()).toBe('headtail')

    const full = `START${'z'.repeat(30_000)}UNIQUE_MIDDLE_MARKER${'z'.repeat(30_000)}END`
    const capture = createBoundedOneShotCapture()
    capture.push('START')
    capture.push('z'.repeat(30_000))
    capture.push('UNIQUE_MIDDLE_MARKER')
    capture.push('z'.repeat(30_000))
    capture.push('END')
    const frame = capture.frameText()
    expect(frame).toBe(capUserBashOutput(full).head)
    expect(frame.includes('UNIQUE_MIDDLE_MARKER')).toBe(false)
    expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(USER_BASH_CONTEXT_MAX_BYTES)
  })

  it('records slave output and leaves stdin on the original write path', () => {
    const capture = createBoundedOneShotCapture()
    let written = ''
    const subprocess: SubprocessHandle = {
      pid: 1,
      getForegroundProcess: () => null,
      write(data: string) {
        written = data
      },
      resize() {},
      kill() {},
      terminateOwnedTree: () => 'unavailable',
      forceKill() {},
      signal() {},
      onData(callback) {
        callback('slave-out')
      },
      onExit() {},
      dispose() {}
    }
    const wrapped = wrapOneShotSubprocess(subprocess, capture)
    wrapped.onData(() => {})
    wrapped.write('stdin-secret')
    expect(written).toBe('stdin-secret')
    expect(capture.frameText()).toBe('slave-out')
  })
})

describe('attachUserBashCapture', () => {
  const grid = { cols: 80, rows: 24 }

  function createRuntime() {
    const runtime = new OrcaRuntimeService()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => grid
    })
    return runtime
  }

  it('reads the normal buffer, spills it mode 0600, and caps the context', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-bash-cap'
    const capture = attachUserBashCapture(runtime, { ptyId })
    const body = `${'x'.repeat(70)}\r\n`.repeat(400)
    try {
      runtime.onPtyData(ptyId, `HEAD_LINE\r\n${body}TAIL_LINE`, 1)
      runtime.onPtyData(ptyId, '\x1b[?1049hsecret-alt-frame\r\n', 2)
      await runtime.onPtyExit(ptyId, 3)
      const result = await capture.finish(3)
      expect(result).not.toBeNull()
      if (!result) {
        return
      }
      spills.push(result.spillPath)
      const text = result.lines.join('\n')
      expect(text).toContain('HEAD_LINE')
      expect(text).toContain('TAIL_LINE')
      expect(text).not.toContain('secret-alt-frame')
      expect(result.usedAlternateScreen).toBe(true)
      expect(result.exitCode).toBe(3)
      expect(result.output.truncated).toBe(true)
      expect(result.output.byteLength).toBe(Buffer.byteLength(text))
      expect(Buffer.byteLength(result.output.head)).toBeLessThanOrEqual(USER_BASH_CONTEXT_MAX_BYTES)
      expect(statSync(result.spillPath).mode & 0o777).toBe(0o600)
      const spilled = readFileSync(result.spillPath, 'utf8')
      expect(spilled).toBe(text)
      expect(spilled).not.toContain('secret-alt-frame')
    } finally {
      capture.dispose()
    }
  })
})
