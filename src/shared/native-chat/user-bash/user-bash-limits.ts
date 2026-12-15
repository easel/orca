import { createHash } from 'node:crypto'
import type { AgentJournalBoundedPayload } from '../../agent-session/journal/agent-session-journal-types'
import {
  clampUtf8TextPrefix,
  clampUtf8TextTail,
  getUtf8ByteLength
} from '../../text/utf8-byte-limits'

/** Injected user-bash context, and a one-shot daemon frame, stay within this many UTF-8 bytes. */
export const USER_BASH_CONTEXT_MAX_BYTES = 16_384

/** Backoff budget for completing a running user-bash row after exit; then the journal stays running. */
export const USER_BASH_EXIT_WRITE_RETRY_BUDGET_MS = 2_000

export function userBashTruncationMarker(byteLength: number): string {
  return `\n… user bash output truncated, ${byteLength} bytes in total …\n`
}

/** Head and tail sized so the marked frame stays within `maxBytes`. */
export function boundUserBashFrame(
  prefixSource: string,
  suffixSource: string,
  byteLength: number,
  maxBytes = USER_BASH_CONTEXT_MAX_BYTES
): string {
  const mark = userBashTruncationMarker(byteLength)
  const edge = Math.floor((maxBytes - getUtf8ByteLength(mark)) / 2)
  if (edge <= 0) {
    return clampUtf8TextPrefix(mark, maxBytes)
  }
  return `${clampUtf8TextPrefix(prefixSource, edge)}${mark}${clampUtf8TextTail(suffixSource, edge).text}`
}

/** Caps command output from its prefix and suffix. `byteLength` and `digest` name the original. */
export function capUserBashOutput(
  text: string,
  maxBytes = USER_BASH_CONTEXT_MAX_BYTES
): AgentJournalBoundedPayload {
  const byteLength = getUtf8ByteLength(text)
  const digest = createHash('sha256').update(text, 'utf8').digest('hex')
  if (byteLength <= maxBytes) {
    return { head: text, byteLength, digest, truncated: false }
  }
  return {
    head: boundUserBashFrame(text, text, byteLength, maxBytes),
    byteLength,
    digest,
    truncated: true
  }
}
