export const ONE_SHOT_CAPABILITY_STDIN_ARG = '--one-shot-capability-stdin'
const MAX_STARTUP_CAPABILITY_BYTES = 4096

type OneShotCapabilityInputStream = NodeJS.ReadableStream & {
  destroyed?: boolean
  readableEnded?: boolean
  pause?: () => unknown
  destroy?: () => unknown
}

export type ParsedDaemonArgs = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  /** GUI-spawned daemons only — headless serve/SSH daemons must survive session loss. */
  loginSessionWatch?: boolean
  freshDaemonScope?: boolean
  oneShotCapabilityStdin?: boolean
  logFilePath?: string
}

export function parseArgs(argv: string[]): ParsedDaemonArgs {
  let socketPath = ''
  let tokenPath = ''
  let logFilePath = ''
  let pidPath = ''
  let launchNonce = ''
  let entryPath = ''
  let appVersion = ''
  let spawnerExecPath = ''
  let loginSessionWatch = false
  let freshDaemonScope = false
  let oneShotCapabilityStdin = false

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--socket' && argv[i + 1]) {
      socketPath = argv[i + 1]
      i++
    } else if (argv[i] === '--token' && argv[i + 1]) {
      tokenPath = argv[i + 1]
      i++
    } else if (argv[i] === '--log-file' && argv[i + 1]) {
      logFilePath = argv[i + 1]
      i++
    } else if (argv[i] === '--pid-record') {
      const value = argv[++i]
      if (!value || !value.trim()) {
        throw new Error('Daemon argument --pid-record requires a non-empty value')
      }
      pidPath = value
    } else if (argv[i] === '--launch-nonce') {
      const value = argv[++i]
      if (!value || !value.trim()) {
        throw new Error('Daemon argument --launch-nonce requires a non-empty value')
      }
      launchNonce = value
    } else if (argv[i] === '--entry-path' && argv[i + 1]) {
      entryPath = argv[i + 1]
      i++
    } else if (argv[i] === '--app-version' && argv[i + 1]) {
      appVersion = argv[i + 1]
      i++
    } else if (argv[i] === '--spawner-exec-path' && argv[i + 1]) {
      spawnerExecPath = argv[i + 1]
      i++
    } else if (argv[i] === '--login-session-watch') {
      loginSessionWatch = true
    } else if (argv[i] === '--fresh-daemon-scope') {
      freshDaemonScope = true
    } else if (argv[i] === ONE_SHOT_CAPABILITY_STDIN_ARG) {
      oneShotCapabilityStdin = true
    }
  }

  if (!socketPath || !tokenPath) {
    throw new Error('Usage: daemon-entry --socket <path> --token <path> [--log-file <path>]')
  }

  if ((pidPath && !launchNonce) || (!pidPath && launchNonce)) {
    throw new Error('Daemon PID record path and launch nonce must be provided together')
  }

  return {
    socketPath,
    tokenPath,
    ...(pidPath ? { pidPath, launchNonce } : {}),
    ...(entryPath ? { entryPath } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(spawnerExecPath ? { spawnerExecPath } : {}),
    ...(loginSessionWatch ? { loginSessionWatch } : {}),
    ...(freshDaemonScope ? { freshDaemonScope } : {}),
    ...(oneShotCapabilityStdin ? { oneShotCapabilityStdin } : {}),
    ...(logFilePath ? { logFilePath } : {})
  }
}

export function serializeOneShotCapabilityPayload(token: string): string {
  return `${JSON.stringify({ oneShotIsolationAuthToken: token })}\n`
}

export function readOneShotCapabilityFromStdin(
  stream: OneShotCapabilityInputStream = process.stdin,
  timeoutMs = 2_000
): Promise<string | undefined> {
  if (stream.destroyed || stream.readableEnded) {
    return Promise.resolve(undefined)
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const finish = (raw: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('end', onEnd)
      stream.off('close', onClose)
      stream.off('error', onError)
      // Drop the startup pipe immediately so later helpers or PTYs never inherit fd 0.
      stream.pause?.()
      stream.destroy?.()
      if (raw === null) {
        resolve(undefined)
        return
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'oneShotIsolationAuthToken' in parsed &&
          typeof parsed.oneShotIsolationAuthToken === 'string'
        ) {
          const token = parsed.oneShotIsolationAuthToken.trim()
          resolve(token.length > 0 ? token : undefined)
          return
        }
      } catch {
        // Malformed capability frame fails closed.
      }
      resolve(undefined)
    }

    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += buf.length
      if (totalBytes > MAX_STARTUP_CAPABILITY_BYTES) {
        finish(null)
        return
      }
      const newlineIndex = buf.indexOf(0x0a)
      if (newlineIndex !== -1) {
        chunks.push(buf.subarray(0, newlineIndex))
        finish(Buffer.concat(chunks).toString('utf8'))
        return
      }
      chunks.push(buf)
    }

    const onEnd = (): void => {
      finish(Buffer.concat(chunks).toString('utf8'))
    }

    const onClose = (): void => {
      finish(Buffer.concat(chunks).toString('utf8'))
    }

    const onError = (): void => {
      finish(null)
    }

    const timer = setTimeout(() => finish(null), timeoutMs)
    timer.unref?.()

    stream.on('data', onData)
    stream.on('end', onEnd)
    stream.on('close', onClose)
    stream.on('error', onError)
  })
}
