/* oxlint-disable typescript/consistent-type-assertions -- SAFETY: test doubles supply only the fields the code under test reads. */
import { PassThrough } from 'node:stream'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  ONE_SHOT_CAPABILITY_STDIN_ARG,
  parseArgs,
  readOneShotCapabilityFromStdin,
  serializeOneShotCapabilityPayload
} from './daemon-command-arguments'
import { buildDaemonScriptArgs, spawnDaemonChildProcess } from './daemon-launched-child-spawn'

type ChildProbeReport = {
  env: Record<string, string | undefined>
  argv: string[]
  rawStdin: string
  stdinDestroyed: boolean
}

const CHILD_PROBE_SCRIPT = `
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const rawStdin = Buffer.concat(chunks).toString('utf8');
  process.stdin.pause();
  process.stdin.destroy();
  process.send({
    env: process.env,
    argv: process.argv,
    rawStdin,
    stdinDestroyed: process.stdin.destroyed
  }, () => {
    process.exit(0);
  });
});
process.stdin.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
`

describe('daemon launched child one-shot capability delivery', () => {
  let dir = ''
  let previousEnvCapability: string | undefined

  beforeEach(() => {
    previousEnvCapability = process.env.ORCA_DAEMON_ONE_SHOT_CAPABILITY
    dir = mkdtempSync(join(tmpdir(), 'daemon-spawn-capability-'))
    setAppEnvironment({
      getPath: () => dir,
      getAppPath: () => dir,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
  })

  afterEach(() => {
    if (previousEnvCapability === undefined) {
      delete process.env.ORCA_DAEMON_ONE_SHOT_CAPABILITY
    } else {
      process.env.ORCA_DAEMON_ONE_SHOT_CAPABILITY = previousEnvCapability
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('delivers the capability over stdin without putting it in the child env or argv', async () => {
    const secret = 'per-launch-one-shot-secret-value-0123456789abcdef'
    process.env.ORCA_DAEMON_ONE_SHOT_CAPABILITY = 'stale-parent-env-secret'
    const scriptPath = join(dir, 'child-probe.mjs')
    writeFileSync(scriptPath, CHILD_PROBE_SCRIPT, 'utf8')

    const child = spawnDaemonChildProcess(
      {
        entryPath: scriptPath,
        forkEntryPath: scriptPath,
        userDataPath: dir,
        socketPath: join(dir, 'daemon.sock'),
        tokenPath: join(dir, 'daemon.token'),
        pidPath: join(dir, 'daemon.pid'),
        launchNonce: 'nonce-cap-test',
        macosLoginSessionWatch: false,
        oneShotIsolationAuthToken: secret
      },
      false
    )

    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    try {
      const report = await new Promise<ChildProbeReport>((resolve, reject) => {
        let settled = false
        child.once('message', (msg) => {
          settled = true
          resolve(msg as ChildProbeReport)
        })
        child.once('error', (err) => {
          if (!settled) {
            settled = true
            reject(err)
          }
        })
        child.once('exit', (code, signal) => {
          if (!settled) {
            settled = true
            reject(
              new Error(`Child exited before reporting (code=${code}, signal=${signal}): ${stderr}`)
            )
          }
        })
      })

      expect(Object.hasOwn(report.env, 'ORCA_DAEMON_ONE_SHOT_CAPABILITY')).toBe(false)
      for (const [key, value] of Object.entries(report.env)) {
        expect(key).not.toContain(secret)
        expect(value ?? '').not.toContain(secret)
      }
      expect(report.argv).toContain(ONE_SHOT_CAPABILITY_STDIN_ARG)
      for (const arg of report.argv) {
        expect(arg).not.toContain(secret)
      }
      expect(JSON.parse(report.rawStdin)).toEqual({ oneShotIsolationAuthToken: secret })
      expect(report.stdinDestroyed).toBe(true)
    } finally {
      if (child.connected) {
        child.disconnect()
      }
      child.stderr?.destroy()
      child.stdin?.destroy()
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      child.unref()
    }
  })

  it('marks capability stdin mode in daemon script args without placing the token in argv', () => {
    const secret = 'argv-must-not-contain-this-capability'
    const base = {
      entryPath: '/app/out/main/daemon-entry.js',
      userDataPath: '/tmp/orca-user-data',
      socketPath: '/tmp/orca-runtime/daemon.sock',
      tokenPath: '/tmp/orca-runtime/daemon.token',
      pidPath: '/tmp/orca-runtime/daemon.pid',
      launchNonce: 'nonce-1',
      macosLoginSessionWatch: false
    }

    const withCapability = buildDaemonScriptArgs(
      { ...base, oneShotIsolationAuthToken: secret },
      '/app/orca'
    )
    expect(withCapability).toContain(ONE_SHOT_CAPABILITY_STDIN_ARG)
    expect(withCapability.some((arg) => arg.includes(secret))).toBe(false)
    expect(parseArgs(withCapability).oneShotCapabilityStdin).toBe(true)

    const withoutCapability = buildDaemonScriptArgs(base, '/app/orca')
    expect(withoutCapability).not.toContain(ONE_SHOT_CAPABILITY_STDIN_ARG)
    expect(parseArgs(withoutCapability).oneShotCapabilityStdin).toBeUndefined()
  })

  it('reads the capability once from stdin, destroys the stream, and fails closed on invalid input', async () => {
    const secret = 'stdin-once-secret'
    const validStream = new PassThrough()
    const validPromise = readOneShotCapabilityFromStdin(validStream)
    validStream.end(serializeOneShotCapabilityPayload(secret))
    await expect(validPromise).resolves.toBe(secret)
    expect(validStream.destroyed).toBe(true)
    await expect(readOneShotCapabilityFromStdin(validStream)).resolves.toBeUndefined()

    const emptyStream = new PassThrough()
    const emptyPromise = readOneShotCapabilityFromStdin(emptyStream)
    emptyStream.end()
    await expect(emptyPromise).resolves.toBeUndefined()
    expect(emptyStream.destroyed).toBe(true)

    const invalidJsonStream = new PassThrough()
    const invalidJsonPromise = readOneShotCapabilityFromStdin(invalidJsonStream)
    invalidJsonStream.end('{not-json\n')
    await expect(invalidJsonPromise).resolves.toBeUndefined()
    expect(invalidJsonStream.destroyed).toBe(true)

    const blankTokenStream = new PassThrough()
    const blankTokenPromise = readOneShotCapabilityFromStdin(blankTokenStream)
    blankTokenStream.end(serializeOneShotCapabilityPayload('   '))
    await expect(blankTokenPromise).resolves.toBeUndefined()
    expect(blankTokenStream.destroyed).toBe(true)

    const oversizedStream = new PassThrough()
    const oversizedPromise = readOneShotCapabilityFromStdin(oversizedStream)
    oversizedStream.write('x'.repeat(5000))
    await expect(oversizedPromise).resolves.toBeUndefined()
    expect(oversizedStream.destroyed).toBe(true)

    const stalledStream = new PassThrough()
    const stalledPromise = readOneShotCapabilityFromStdin(stalledStream, 25)
    await expect(stalledPromise).resolves.toBeUndefined()
    expect(stalledStream.destroyed).toBe(true)
  })
})
