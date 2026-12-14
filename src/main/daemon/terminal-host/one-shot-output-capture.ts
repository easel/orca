import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import {
  USER_BASH_CONTEXT_MAX_BYTES,
  boundUserBashFrame
} from '../../../shared/native-chat/user-bash/user-bash-limits'
import { clampUtf8TextPrefix, clampUtf8TextTail } from '../../../shared/text/utf8-byte-limits'

export type BoundedOneShotCapture = {
  push(chunk: string): void
  /** Text safe for ExitEvent and CreateOrAttachResult. Exact bytes when they fit. */
  frameText(): string
}

/**
 * Keeps a one-shot's slave output for the daemon frame. Past the cap, only a head and a tail
 * stay in memory; the middle is not retained.
 */
export function createBoundedOneShotCapture(
  maxBytes = USER_BASH_CONTEXT_MAX_BYTES
): BoundedOneShotCapture {
  const half = Math.floor(maxBytes / 2)
  let totalBytes = 0
  let exact = ''
  let overflowing = false
  let head = ''
  let tail = ''

  return {
    push(chunk) {
      if (chunk.length === 0) {
        return
      }
      totalBytes += Buffer.byteLength(chunk, 'utf8')
      if (!overflowing) {
        exact += chunk
        if (Buffer.byteLength(exact, 'utf8') <= maxBytes) {
          return
        }
        overflowing = true
        head = clampUtf8TextPrefix(exact, half)
        tail = clampUtf8TextTail(exact, half).text
        exact = ''
        return
      }
      tail += chunk
      if (Buffer.byteLength(tail, 'utf8') > half) {
        tail = clampUtf8TextTail(tail, half).text
      }
    },
    frameText() {
      if (!overflowing) {
        return exact
      }
      return boundUserBashFrame(head, tail, totalBytes, maxBytes)
    }
  }
}

/** Records PTY slave output only. `write` stays the original stdin path. */
export function wrapOneShotSubprocess(
  subprocess: SubprocessHandle,
  capture: BoundedOneShotCapture
): SubprocessHandle {
  return {
    ...subprocess,
    onData: (callback) =>
      subprocess.onData((data) => {
        capture.push(data)
        callback(data)
      })
  }
}
