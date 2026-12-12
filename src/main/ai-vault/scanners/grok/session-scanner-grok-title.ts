import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  findGrokChatHistoryBySessionId,
  isSafeGrokSessionId,
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '../../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { readGrokMetadataRecord } from './session-scanner-grok-agent-host-metadata'

const LEGACY_MISS_TTL_MS = 60_000
const LEGACY_MISS_MAX_ENTRIES = 256
const legacyMissedAt = new Map<string, number>()

// An unreadable store must not hide the session's name in another one.
function readRecord(path: string, signal?: AbortSignal) {
  return readGrokMetadataRecord(path, signal).catch(() => null)
}

/** A missing id costs a scan of every session group, so a miss is remembered for up to a minute. */
async function findLegacyChatHistory(sessionId: string): Promise<string | null> {
  const missedAt = legacyMissedAt.get(sessionId)
  if (missedAt !== undefined && Date.now() - missedAt < LEGACY_MISS_TTL_MS) {
    return null
  }
  legacyMissedAt.delete(sessionId)
  const path = await findGrokChatHistoryBySessionId(resolveGrokSessionsDir(), sessionId)
  if (!path) {
    legacyMissedAt.set(sessionId, Date.now())
    if (legacyMissedAt.size > LEGACY_MISS_MAX_ENTRIES) {
      legacyMissedAt.delete(legacyMissedAt.keys().next().value!)
    }
  }
  return path
}

/** Grok's own session name, by id alone: its hooks report no transcript path. */
export async function readGrokSessionTitle(
  sessionId: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (!isSafeGrokSessionId(sessionId)) {
    return null
  }
  // Grok Build desktop ignores GROK_HOME.
  for (const hostDir of [
    join(resolveGrokHomeDir(), 'agent-host'),
    join(homedir(), '.grok', 'agent-host-daemon')
  ]) {
    const record = await readRecord(join(hostDir, 'sessions', sessionId, 'meta.json'), signal)
    const title = normalizeTitleText(extractString(record?.title) ?? '')
    if (title && record?.sessionId === sessionId) {
      return title
    }
  }
  const chatHistory = signal?.aborted ? null : await findLegacyChatHistory(sessionId)
  if (!chatHistory) {
    return null
  }
  const summary = await readRecord(join(dirname(chatHistory), 'summary.json'), signal)
  return asRecord(summary?.info)?.id === sessionId
    ? normalizeTitleText(extractString(summary?.generated_title) ?? '')
    : null
}
