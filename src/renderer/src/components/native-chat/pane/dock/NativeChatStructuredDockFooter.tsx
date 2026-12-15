import type { RefObject } from 'react'
import { useCallback, useMemo, useState } from 'react'
import { BotServerOutageCard } from '@/components/bots/BotServerOutageCard'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { NativeChatComposer } from '../../composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { NativeChatInstallSlot } from '../../host-access/NativeChatInstallSlot'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import { NativeChatDockStandaloneJoinedCardSlot } from './native-chat-dock-joined-card'
import {
  NativeChatUserBashDock,
  type ActiveUserBashRun
} from '../../user-bash/NativeChatUserBashDock'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { translate } from '@/i18n/i18n'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'

export type { ActiveUserBashRun }

type ComposerProps = Parameters<typeof NativeChatComposer>[0]

/** Bottom of a structured chat's dock: standalone joined card (when no joinable surface is shown),
 *  bot server outage recovery, agent install slot, and the chat composer. */
export function NativeChatStructuredDockFooter({
  pane,
  paneKey,
  composerRef,
  composerShown,
  botServerDown,
  hostOutage,
  install,
  setupFailedInCard,
  composerStopControls,
  steerHead,
  transport,
  notices,
  messages
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  paneKey: string
  composerRef: RefObject<NativeChatComposerHandle | null>
  composerShown: boolean
  botServerDown: boolean
  hostOutage: Parameters<typeof BotServerOutageCard>[0]['outage'] | null
  install: Parameters<typeof NativeChatInstallSlot>[0]['install'] & {
    unavailableHint?: string
  }
  setupFailedInCard: boolean
  composerStopControls: Partial<ComposerProps>
  steerHead: ComposerProps['steerHead']
  transport: ComposerProps['structuredTransport']
  notices: ComposerProps['notices']
  messages: NonNullable<ComposerProps['recallSource']>['messages']
}): React.JSX.Element {
  const bashLocalOnly = pane.target.kind === 'local'
  const [activeUserBash, setActiveUserBash] = useState<ActiveUserBashRun | null>(null)
  const clearUserBash = useCallback(() => setActiveUserBash(null), [])

  const composerTransport = useMemo((): NativeChatStructuredComposerTransport | undefined => {
    if (!transport || !bashLocalOnly) {
      return transport
    }
    return {
      ...transport,
      runUserBash: async (command: string) => {
        try {
          const result = await callStructuredAgentSession<{
            runId: string
            ptyId: string
          }>(pane.target, 'agentSession.startUserBash', {
            sessionId: pane.sessionId,
            command
          })
          setActiveUserBash({
            runId: result.runId,
            ptyId: result.ptyId,
            command,
            startedAt: Date.now(),
            target: pane.target
          })
        } catch (error) {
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
        }
      }
    }
  }, [bashLocalOnly, pane.sessionId, pane.target, transport])

  return (
    <>
      <NativeChatDockStandaloneJoinedCardSlot />
      {botServerDown && hostOutage ? (
        <BotServerOutageCard key={hostOutage.environmentId} outage={hostOutage} />
      ) : null}
      {composerShown && <NativeChatInstallSlot install={install} inCard={setupFailedInCard} />}
      {activeUserBash ? (
        <NativeChatUserBashDock run={activeUserBash} onExited={clearUserBash} />
      ) : null}
      {composerShown ? (
        <NativeChatComposer
          ref={composerRef}
          terminalTabId={pane.tabId}
          paneKey={paneKey}
          draftScopeKey={structuredAgentSessionDraftScopeKey(pane.sessionId)}
          targetPtyId={null}
          agent={pane.agent}
          {...composerStopControls}
          unavailableHint={install.unavailableHint}
          steerHead={steerHead}
          structuredTransport={composerTransport}
          notices={notices}
          recallSource={{ messages, withoutImageMarkers: true }}
        />
      ) : null}
    </>
  )
}
