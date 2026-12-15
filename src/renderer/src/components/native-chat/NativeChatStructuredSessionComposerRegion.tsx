import type { ReactNode } from 'react'
import { NativeChatPairedServerAskStack } from './paired-server-asks/NativeChatPairedServerAskStack'
import { NativeChatUsageLimitActionsProvider } from './usage/NativeChatUsageLimitActions'
import { NativeChatStructuredDockFooter } from './pane/dock/NativeChatStructuredDockFooter'
import { NativeChatStructuredPromptCard } from './prompts/NativeChatStructuredPromptCard'
import { nativeChatStructuredAsyncQuestion } from './prompts/NativeChatStructuredAsyncQuestion'
import { NativeChatPromptSlotNotices } from './composer/controls/NativeChatComposerNotices'
import { NativeChatQueuedMessageList } from './queue/NativeChatQueuedMessageList'
import { cancelStructuredPrompt } from './session/structured/writes/native-chat-structured-stop-controls'
import { NativeChatStructuredComposerTabStrips } from '@/components/native-chat/pane/actions/NativeChatStructuredComposerTabStrips'
import type { NativeChatStructuredComposerTransport } from './composer/submit/native-chat-structured-composer-transport'
import type { useStructuredAgentSession } from './session/structured/use-structured-agent-session'
import type { useStructuredChatLiveSession } from './session/structured/use-structured-chat-live-session'
import type { useStructuredNativeChatSubmitReveal } from './pane/actions/use-structured-native-chat-submit-reveal'
import type { useStructuredPromptResponseHold } from './prompts/use-structured-prompt-response-hold'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'

type Controller = ReturnType<typeof useStructuredAgentSession>
type Session = ReturnType<typeof useStructuredChatLiveSession>
type Submits = ReturnType<typeof useStructuredNativeChatSubmitReveal>
type PromptResponse = ReturnType<typeof useStructuredPromptResponseHold>

export function NativeChatStructuredSessionComposerRegion({
  usageProviderProps,
  subagentsDock,
  subagentsPromptSlot,
  pairedAsks,
  prompt,
  promptResponse,
  promptsUnanswerable,
  isVisible,
  isFocusedGroup,
  focusComposer,
  imageRuntimeContext,
  transport,
  controller,
  session,
  submits,
  activeProps,
  paneKey,
  tabId,
  sessionId,
  agentLabel,
  ownerWorktreeId,
  questionAnswerInputRef,
  composerShown,
  notices,
  startFailures,
  steerHeld,
  activeAgent,
  userBashDock,
  dockFooter
}: {
  usageProviderProps: Omit<
    React.ComponentProps<typeof NativeChatUsageLimitActionsProvider>,
    'children'
  >
  subagentsDock: ReactNode
  subagentsPromptSlot: (node: ReactNode) => ReactNode
  pairedAsks: React.ComponentProps<typeof NativeChatPairedServerAskStack>
  prompt: StructuredPromptItem | null
  promptResponse: PromptResponse
  promptsUnanswerable: boolean
  isVisible: boolean
  isFocusedGroup: boolean
  focusComposer: () => void
  imageRuntimeContext: Parameters<typeof NativeChatStructuredComposerTabStrips>[0]['runtimeContext']
  transport: NativeChatStructuredComposerTransport
  controller: Controller
  session: Session
  submits: Submits
  activeProps: Omit<NativeChatStructuredViewProps, 'mode'>
  paneKey: string
  tabId: string
  sessionId: string
  agentLabel: string
  ownerWorktreeId: string | null
  questionAnswerInputRef: React.RefObject<HTMLTextAreaElement | null>
  composerShown: boolean
  notices: React.ComponentProps<typeof NativeChatPromptSlotNotices>['notices']
  startFailures: React.ComponentProps<typeof NativeChatQueuedMessageList>['statedFailures']
  steerHeld: boolean
  activeAgent: AgentType
  userBashDock: ReactNode
  dockFooter: React.ComponentProps<typeof NativeChatStructuredDockFooter>
}): React.JSX.Element {
  return (
    <NativeChatUsageLimitActionsProvider {...usageProviderProps}>
      {subagentsDock}
      <NativeChatPairedServerAskStack {...pairedAsks} />
      {prompt ? null : (
        <NativeChatStructuredComposerTabStrips
          runtimeContext={imageRuntimeContext}
          threadGoal={controller.threadGoal}
          transport={transport}
          isWorking={controller.isWorking}
          isVisible={isVisible}
          turnId={controller.turnId}
          workingStartedAt={controller.workingStartedAt}
          target={activeProps.target}
          focusComposer={focusComposer}
        />
      )}
      {composerShown ? null : <NativeChatPromptSlotNotices notices={notices} />}
      {subagentsPromptSlot(
        <NativeChatStructuredPromptCard
          key={prompt ? `${prompt.itemId}:${prompt.revision}` : undefined}
          {...{ prompt, promptResponse }}
          awaitingAuthority={controller.awaitingPromptAuthority}
          declineReply={{ send: transport.send, sessionId, agentLabel }}
          onCancel={() => cancelStructuredPrompt(controller, prompt)}
          shouldFocus={!promptsUnanswerable && isVisible && isFocusedGroup}
          answerInputRef={questionAnswerInputRef}
          attachTo={{
            target: activeProps.target,
            paneKey,
            tabId,
            worktreeId: ownerWorktreeId ?? undefined,
            sessionId,
            runtimeEnvironmentId: transport.runtimeEnvironmentId
          }}
        />
      )}
      {nativeChatStructuredAsyncQuestion(activeProps, controller, session, transport, submits)}
      <NativeChatQueuedMessageList
        controller={submits.queuedMessages}
        chatWorktreeId={ownerWorktreeId ?? null}
        agentName={agentLabel}
        statedFailures={startFailures}
        steerHeld={steerHeld}
        focusComposer={focusComposer}
        editAttachTo={{ terminalTabId: tabId, agent: activeAgent, transport }}
      />
      {userBashDock}
      <NativeChatStructuredDockFooter {...dockFooter} />
    </NativeChatUsageLimitActionsProvider>
  )
}
