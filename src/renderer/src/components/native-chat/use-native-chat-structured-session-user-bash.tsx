import type { ReactNode } from 'react'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredComposerTransport } from './composer/submit/native-chat-structured-composer-transport'
import {
  NativeChatUserBashContext,
  useNativeChatUserBashSession
} from './user-bash/NativeChatUserBashRow'

export function useNativeChatStructuredSessionUserBash(args: {
  sessionId: string
  target: RuntimeClientTarget
  journalItems: readonly AgentJournalRenderItem[]
  onError: (message: string) => void
  baseTransport: NativeChatStructuredComposerTransport
}): {
  transport: NativeChatStructuredComposerTransport
  dock: ReactNode
  Provider: ({ children }: { children: ReactNode }) => React.JSX.Element
} {
  const bash = useNativeChatUserBashSession(args)
  const Provider = ({ children }: { children: ReactNode }) => (
    <NativeChatUserBashContext.Provider value={bash.excludeContext}>
      {children}
    </NativeChatUserBashContext.Provider>
  )
  return {
    transport: bash.wrapComposerTransport(args.baseTransport) ?? args.baseTransport,
    dock: bash.dock,
    Provider
  }
}
