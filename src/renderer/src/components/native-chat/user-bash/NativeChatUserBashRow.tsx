import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { SquareTerminal, X } from 'lucide-react'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  USER_BASH_NOTE_COPY,
  userBashOf,
  type UserBashJournalRecord
} from '../../../../../shared/native-chat/user-bash/user-bash-journal-item'
import { formatNativeChatDuration } from '../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useNativeChatElapsedSeconds } from '../conversation/turns/use-native-chat-elapsed-seconds'
import { NativeChatEventIcon, NativeChatEventRow } from '../messages/events/NativeChatEventRow'
import { RUN_LINK_BUTTON } from '../automation-run/automation-run-link-button'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatUserBashDock, type ActiveUserBashRun } from './NativeChatUserBashDock'

export type NativeChatUserBashContextValue = {
  exclude: (runId: string, excluded: boolean) => Promise<void>
} | null

export const NativeChatUserBashContext = createContext<NativeChatUserBashContextValue>(null)

function useNativeChatUserBashActions(): NativeChatUserBashContextValue {
  return useContext(NativeChatUserBashContext)
}

export function useNativeChatUserBashSession(args: {
  sessionId: string
  target: RuntimeClientTarget
  journalItems: readonly AgentJournalRenderItem[]
  onError: (message: string) => void
}): {
  excludeContext: NativeChatUserBashContextValue
  wrapComposerTransport: (
    transport: NativeChatStructuredComposerTransport
  ) => NativeChatStructuredComposerTransport
  dock: ReactNode
} {
  const { sessionId, target, journalItems, onError } = args
  const bashLocalOnly = target.kind === 'local'
  const [startedUserBash, setActiveUserBash] = useState<ActiveUserBashRun | null>(null)
  const activeUserBash = useMemo(
    () => resolveActiveUserBash(startedUserBash, journalItems, bashLocalOnly, target),
    [startedUserBash, journalItems, bashLocalOnly, target]
  )
  const activeUserBashRef = useRef(activeUserBash)
  useEffect(() => {
    activeUserBashRef.current = activeUserBash
  }, [activeUserBash])

  const clearActiveUserBash = useCallback((runId: string) => {
    setActiveUserBash((current) => (current?.runId === runId ? null : current))
  }, [])

  const exclude = useCallback(
    async (runId: string, excluded: boolean) => {
      if (!bashLocalOnly) {
        return
      }
      try {
        await callStructuredAgentSession(target, 'agentSession.excludeUserBash', {
          sessionId,
          runId,
          excluded
        })
      } catch (error) {
        const message =
          error instanceof RuntimeRpcCallError
            ? error.message
            : error instanceof Error
              ? error.message
              : translate(
                  'components.native-chat.bash.excludeFailed',
                  'Could not update Bash Mode context.'
                )
        onError(message)
      }
    },
    [bashLocalOnly, onError, sessionId, target]
  )

  const excludeContext = useMemo(
    (): NativeChatUserBashContextValue => (bashLocalOnly ? { exclude } : null),
    [bashLocalOnly, exclude]
  )

  const wrapComposerTransport = useCallback(
    (transport: NativeChatStructuredComposerTransport): NativeChatStructuredComposerTransport => {
      if (!bashLocalOnly) {
        return transport
      }
      return {
        ...transport,
        runUserBash: async (command: string) => {
          if (activeUserBashRef.current) {
            transport.onError(
              translate(
                'components.native-chat.bash.alreadyRunning',
                'A shell command is already running.'
              )
            )
            throw new Error('user-bash-already-running')
          }
          try {
            const result = await callStructuredAgentSession<{
              runId: string
              ptyId: string
            }>(target, 'agentSession.startUserBash', {
              sessionId,
              command
            })
            setActiveUserBash({
              runId: result.runId,
              ptyId: result.ptyId,
              command,
              startedAt: Date.now(),
              target
            })
          } catch (error) {
            if (error instanceof Error && error.message === 'user-bash-already-running') {
              throw error
            }
            const message =
              error instanceof RuntimeRpcCallError
                ? error.message
                : error instanceof Error
                  ? error.message
                  : translate(
                      'components.native-chat.bash.startFailed',
                      'Could not start the shell command.'
                    )
            transport.onError(message)
            throw error instanceof Error ? error : new Error(message)
          }
        }
      }
    },
    [bashLocalOnly, sessionId, target]
  )

  const dock =
    activeUserBash && bashLocalOnly ? (
      <NativeChatUserBashDock
        run={activeUserBash}
        onExited={() => clearActiveUserBash(activeUserBash.runId)}
        onDismiss={() => clearActiveUserBash(activeUserBash.runId)}
      />
    ) : null

  return { excludeContext, wrapComposerTransport, dock }
}

function resolveActiveUserBash(
  started: ActiveUserBashRun | null,
  journalItems: readonly AgentJournalRenderItem[],
  bashLocalOnly: boolean,
  target: RuntimeClientTarget
): ActiveUserBashRun | null {
  if (!bashLocalOnly) {
    return null
  }
  let running: UserBashJournalRecord | null = null
  let startedCompleted = false
  for (const item of journalItems) {
    if (item.body.kind !== 'status') {
      continue
    }
    const record = userBashOf(item.body)
    if (record?.state === 'running' && running === null) {
      running = record
    }
    if (started && record?.runId === started.runId && record.state === 'completed') {
      startedCompleted = true
    }
  }
  if (started && !startedCompleted) {
    return started
  }
  return running
    ? {
        runId: running.runId,
        ptyId: running.ptyId,
        command: running.command,
        startedAt: running.startedAt,
        target
      }
    : null
}

function userBashDurationSeconds(record: UserBashJournalRecord, elapsed: number): number {
  if (record.state === 'completed' && record.completedAt !== undefined) {
    return Math.max(0, Math.floor((record.completedAt - record.startedAt) / 1000))
  }
  return elapsed
}

function userBashExitLabel(
  record: UserBashJournalRecord,
  t: ReturnType<typeof useTranslate>
): string | null {
  if (record.state === 'running') {
    return t('components.native-chat.bash.running', USER_BASH_NOTE_COPY.running)
  }
  if (record.exitCode === null) {
    return t('components.native-chat.bash.completed', USER_BASH_NOTE_COPY.completed)
  }
  return t('components.native-chat.tool.exitCode', 'exit {{value0}}', {
    value0: record.exitCode
  })
}

function openUserBashSpill(path: string): void {
  void window.api.shell.openFilePath(path, getRuntimeTargetHostId({ kind: 'local' }))
}

/** A settled Bash Mode run in the transcript; shows journal output only, never the live capture PTY. */
export function NativeChatUserBashRow({
  record,
  cleared = false
}: {
  record: UserBashJournalRecord
  /** A later /clear left it unread for good. */
  cleared?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const actions = useNativeChatUserBashActions()
  const elapsed = useNativeChatElapsedSeconds(record.startedAt, record.state === 'running')
  const duration = formatNativeChatDuration(userBashDurationSeconds(record, elapsed), t)
  const exitLabel = userBashExitLabel(record, t)
  const failed = record.state === 'completed' && record.exitCode !== null && record.exitCode !== 0
  const badge =
    record.state === 'running'
      ? 'running'
      : failed
        ? 'failed'
        : record.state === 'completed'
          ? 'passed'
          : null
  const output = record.output?.head.trim()
  const spillHint = record.output?.truncated === true || record.spillPath !== undefined
  const contextNote = record.excluded
    ? t('components.native-chat.bash.excluded', USER_BASH_NOTE_COPY.excluded)
    : record.readWith !== undefined
      ? t('components.native-chat.bash.read', USER_BASH_NOTE_COPY.read)
      : cleared
        ? t('components.native-chat.bash.cleared', USER_BASH_NOTE_COPY.cleared)
        : t('components.native-chat.bash.notRead', USER_BASH_NOTE_COPY.notRead)
  const showExclude =
    actions !== null &&
    record.readWith === undefined &&
    !record.excluded &&
    !cleared &&
    record.state === 'completed'

  return (
    <NativeChatEventRow
      icon={
        <NativeChatEventIcon badge={badge} staticWorkingBadge={record.state === 'running'}>
          <SquareTerminal className="size-3.5 text-chat-foreground-faint" aria-hidden />
        </NativeChatEventIcon>
      }
      label={`$ ${record.command}${exitLabel ? ` · ${exitLabel}` : ''} · ${duration}`}
      disclosureKey={`user-bash:${record.runId}`}
      defaultOpen={record.state === 'completed'}
      clampDetails={false}
      detailsAreRows
      details={
        <div className="space-y-2">
          {output ? (
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-chat-code-border bg-chat-code-surface p-2 font-mono text-xs text-chat-foreground">
              {record.output?.head}
            </pre>
          ) : record.state === 'running' ? (
            <p className="text-xs text-muted-foreground">
              {t('components.native-chat.bash.running', USER_BASH_NOTE_COPY.running)}
            </p>
          ) : null}
          {spillHint ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.native-chat.bash.spillHint',
                'Full output was saved to a private file on this computer.'
              )}
              {record.spillPath ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={RUN_LINK_BUTTON}
                    onClick={() => openUserBashSpill(record.spillPath!)}
                  >
                    {t('components.native-chat.bash.openSpill', 'Open output file')}
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          {record.usedAlternateScreen ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.native-chat.bash.altScreen',
                'This command used the terminal alternate screen; only the normal buffer is shown.'
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{contextNote}</span>
            {showExclude ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="inlineChip"
                onClick={() => void actions.exclude(record.runId, true)}
              >
                <X className="mr-0.5 size-3" aria-hidden />
                {t('components.native-chat.bash.exclude', 'Exclude')}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-sm">
        <span className="shrink-0 text-chat-foreground-faint">$</span>
        <span className="min-w-0 truncate" title={record.command}>
          {record.command}
        </span>
        {exitLabel ? (
          <span
            className={cn(
              'shrink-0 text-xs tabular-nums',
              failed ? 'text-destructive' : 'text-chat-foreground-faint'
            )}
          >
            {exitLabel}
          </span>
        ) : null}
        <span className="ml-auto shrink-0 tabular-nums text-xs text-chat-foreground-faint">
          {duration}
        </span>
      </span>
    </NativeChatEventRow>
  )
}
