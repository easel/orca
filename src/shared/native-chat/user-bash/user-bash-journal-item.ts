import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../agent-session/journal/agent-session-journal-types'

export const USER_BASH_PRESENTATION = 'user-bash'

export type UserBashJournalState = 'running' | 'completed'

export type UserBashJournalRecord = {
  runId: string
  ptyId: string
  command: string
  cwd: string
  state: UserBashJournalState
  exitCode: number | null
  startedAt: number
  completedAt?: number
  output?: AgentJournalBoundedPayload
  spillPath?: string
  usedAlternateScreen?: boolean
  /** When true the user excluded this run from agent context. */
  excluded?: boolean
  /** The person's message (client message id) the agent read this with; absent until then. */
  readWith?: string
}

export const USER_BASH_RIDE_ALONG_LIMITS = {
  perRun: 4_000,
  runs: 8,
  total: 16_000
} as const

export const USER_BASH_NOTE_COPY = {
  running: 'running',
  completed: 'completed',
  excluded: 'Excluded from agent context',
  notRead: "This hasn't been sent to the agent yet.",
  read: 'Sent with your next message.',
  cleared: "Arrived before the chat was cleared. It won't go to the agent."
} as const

function clip(text: string, max: number): string {
  return text.length > max ? `${sliceAtCodeUnitLimit(text, max - 1).trimEnd()}…` : text
}

export function userBashClientMessageId(runId: string): string {
  return `user-bash:${runId}`
}

/** The line a client that predates the structured row paints in its place. */
export function userBashNoteText(
  record: Pick<UserBashJournalRecord, 'command' | 'state' | 'exitCode'>
): string {
  const exit =
    record.state === 'running'
      ? USER_BASH_NOTE_COPY.running
      : record.exitCode === null
        ? USER_BASH_NOTE_COPY.completed
        : `exit ${record.exitCode}`
  return `$ ${record.command} (${exit})`
}

export type UserBashJournalItem = AgentJournalPlainStatusItem & {
  userBash: UserBashJournalRecord
}

export function userBashBody(record: UserBashJournalRecord): UserBashJournalItem {
  return {
    kind: 'status',
    text: userBashNoteText(record),
    presentation: USER_BASH_PRESENTATION,
    userBash: record
  }
}

/** The user bash record on a journal item, or null when it carries none. */
export function userBashOf(body: AgentJournalItemBody): UserBashJournalRecord | null {
  return 'userBash' in body ? readUserBashJournalRecord(body.userBash) : null
}

/** On a projected transcript block, or null when it is not a user bash row. */
export function userBashFromTextBlock(block: {
  type: string
  userBash?: unknown
}): UserBashJournalRecord | null {
  return block.type === 'text' ? readUserBashJournalRecord(block.userBash) : null
}

/** A record as a newer host wrote it, or null for anything that isn't one. */
export function readUserBashJournalRecord(value: unknown): UserBashJournalRecord | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record: Record<string, unknown> = { ...value }
  const strings = ['runId', 'ptyId', 'command', 'cwd'] as const
  if (
    strings.some((key) => typeof record[key] !== 'string') ||
    (record.state !== 'running' && record.state !== 'completed') ||
    (record.exitCode !== null && typeof record.exitCode !== 'number') ||
    typeof record.startedAt !== 'number' ||
    (record.completedAt !== undefined && typeof record.completedAt !== 'number') ||
    (record.spillPath !== undefined && typeof record.spillPath !== 'string') ||
    (record.usedAlternateScreen !== undefined && typeof record.usedAlternateScreen !== 'boolean') ||
    (record.excluded !== undefined && typeof record.excluded !== 'boolean') ||
    (record.readWith !== undefined && typeof record.readWith !== 'string') ||
    (record.output !== undefined && !boundedOutput(record.output))
  ) {
    return null
  }
  return {
    runId: String(record.runId),
    ptyId: String(record.ptyId),
    command: String(record.command),
    cwd: String(record.cwd),
    state: record.state,
    exitCode: record.exitCode === null ? null : Number(record.exitCode),
    startedAt: record.startedAt,
    ...(typeof record.completedAt === 'number' ? { completedAt: record.completedAt } : {}),
    ...(boundedOutput(record.output) ? { output: boundedOutput(record.output)! } : {}),
    ...(typeof record.spillPath === 'string' ? { spillPath: record.spillPath } : {}),
    ...(record.usedAlternateScreen === true ? { usedAlternateScreen: true } : {}),
    ...(record.excluded === true ? { excluded: true } : {}),
    ...(typeof record.readWith === 'string' ? { readWith: record.readWith } : {})
  }
}

function boundedOutput(value: unknown): AgentJournalBoundedPayload | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const payload = new Map<string, unknown>(Object.entries(value))
  const head = payload.get('head')
  const byteLength = payload.get('byteLength')
  const digest = payload.get('digest')
  const truncated = payload.get('truncated')
  if (
    typeof head !== 'string' ||
    typeof byteLength !== 'number' ||
    typeof digest !== 'string' ||
    typeof truncated !== 'boolean'
  ) {
    return null
  }
  return { head, byteLength, digest, truncated }
}

/**
 * What the agent reads ahead of the person's words: unread non-excluded bash runs, oldest first,
 * each output clipped at `perRun`; past `runs`, older runs are only counted; the whole stays under
 * `total`.
 */
export function userBashPreamble(records: readonly UserBashJournalRecord[]): string {
  const { perRun, runs, total } = USER_BASH_RIDE_ALONG_LIMITS
  const ordered = [...records].sort((left, right) => left.startedAt - right.startedAt)
  const head = `[Since your last message: the user ran ${ordered.length} shell command${
    ordered.length === 1 ? '' : 's'
  } locally in Bash Mode. You have not seen this output; they saw it in chat.`
  const lines = ordered.slice(-runs).map((record) => {
    const exit = record.exitCode === null ? '?' : String(record.exitCode)
    const output = record.output?.head.replace(/\s+/g, ' ').trim() ?? ''
    const preview = output ? `: ${clip(output, perRun)}` : ''
    return `- $ ${record.command} (cwd ${record.cwd}, exit ${exit})${preview}`
  })
  const compose = (): string => {
    const earlier = ordered.length - lines.length
    return [
      head,
      ...(earlier > 0 ? [`+${earlier} earlier command${earlier === 1 ? '' : 's'}`] : []),
      ...lines
    ].join('\n')
  }
  while (compose().length + 1 > total && lines.length > 1) {
    lines.shift()
  }
  return `${clip(compose(), total - 1)}]`
}
