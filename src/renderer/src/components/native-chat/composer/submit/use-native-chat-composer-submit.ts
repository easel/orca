import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { useNativeChatViewState } from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatComposerSendIntent } from './native-chat-composer-send-intent'
import {
  submitComposerGoal,
  submitComposerUserBash,
  type NativeChatComposerBashMode,
  type NativeChatStructuredComposerTransport
} from './native-chat-structured-composer-transport'
import type { NativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import type { NativeChatComposerImageAttachment } from '../../attachments/chips/native-chat-image-attachment'
import { nativeChatImagesHoldSend } from '../../attachments/chips/native-chat-image-reattach'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import {
  isBareStructuredAgentSessionGoalCommand,
  isStructuredAgentSessionHostCommand
} from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import {
  structuredAgentSessionModePickDraft,
  structuredAgentSessionPickEntersGoalMode
} from '../../../../../../shared/agent-session/view/structured-agent-session-goal-mode'
import { agentSessionInteractionCommand } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { promptHasInteractionModeSkill } from '../editor/native-chat-prompt-document'
import type { NativeChatResumeCommand } from '../pickers/use-native-chat-resume-command'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import {
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from '../editor/native-chat-composer-input'

import {
  admitNativeChatPastedText,
  resolveNativeChatPastedText
} from '../../paste/native-chat-composer-pasted-text-references'
import { parseComposerBashCommand } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { nativeChatComposerBashUnsupportedNotice } from './native-chat-composer-bash-notice'

export type { NativeChatComposerBashMode }

export type NativeChatComposerGoalMode = {
  /** True while the draft is an objective rather than a message. */
  active: boolean
  exit: () => void
  /** Mode commands apply immediately instead of becoming draft text. */
  interceptPick: <TItem extends NativeChatPickerItem>(
    pick: (item: TItem) => void
  ) => (item: TItem) => void
}

export function useNativeChatComposerSubmit(args: {
  structuredTransport?: NativeChatStructuredComposerTransport
  agent?: AgentType
  draftScopeKey: string
  draft: string
  caret: number
  textareaRef: RefObject<NativeChatComposerInput | null>
  imageAttachments: readonly NativeChatComposerImageAttachment[]
  disabled: boolean
  /** The draft names a bot chat that can't take it (or isn't checked yet): Enter keeps it. */
  held?: boolean
  /** Reason shown on Enter when a picked bot chat holds Send. */
  heldReason?: string
  /** An optional-prompt action still passes the shared paste and attachment admission. */
  submitEmpty?: () => void
  sendPty: () => void
  sendStructured: NativeChatStructuredComposerSend
  /** Commands Orca owns, like `/resume`; `consume` true means the draft never reaches the agent. */
  orcaCommands?: Pick<NativeChatResumeCommand, 'consume' | 'matchesDraft'>
  setDraft: (value: string) => void
  setCaret: (caret: number) => void
}): {
  send: (intent?: NativeChatComposerSendIntent) => void
  goalMode: NativeChatComposerGoalMode
  bashMode: NativeChatComposerBashMode
  messageDelivery: boolean
} {
  const { caret, disabled, draft, draftScopeKey, imageAttachments, sendPty, sendStructured } = args
  const held = args.held === true
  const heldReason = args.heldReason
  const { agent, orcaCommands, setCaret, setDraft, structuredTransport, submitEmpty, textareaRef } =
    args
  const reportedMentionHold = useRef(false)
  useEffect(() => {
    if (!held && reportedMentionHold.current) {
      reportedMentionHold.current = false
      structuredTransport?.onError(null, { refusedWhile: 'mentionHold' })
    }
  }, [held, structuredTransport])
  const threadGoal = structuredTransport?.threadGoal
  const [entered, setEntered] = useNativeChatViewState(`goal-entry:${draftScopeKey}`, false)
  const active = entered && structuredTransport !== undefined
  const [bashToggled, setBashToggled] = useNativeChatViewState(`bash-mode:${draftScopeKey}`, false)
  const bashParsed = parseComposerBashCommand(draft, bashToggled)
  const bashActive = bashParsed.active && structuredTransport?.runUserBash !== undefined

  const interceptPick = useCallback(
    <TItem extends NativeChatPickerItem>(pick: (item: TItem) => void) =>
      (item: TItem) => {
        const mode =
          item.kind === 'command' && item.orcaOwned
            ? agentSessionInteractionCommand(agent ?? '', item.token)
            : null
        const modePick =
          mode !== null &&
          structuredTransport?.optionSnapshot.some((entry) => entry.id === 'interactionMode')
        if (
          !structuredTransport ||
          (!modePick && !structuredAgentSessionPickEntersGoalMode(item, threadGoal !== undefined))
        ) {
          pick(item)
          return
        }
        const input = textareaRef.current
        const next = structuredAgentSessionModePickDraft(
          input?.value ?? draft,
          input?.selectionStart ?? caret,
          item
        )
        if (!next) {
          return
        }
        if (modePick && mode !== null) {
          if (!structuredTransport.optionsSurface.admits?.('interactionMode', mode)) {
            input?.focus()
            return
          }
          runSessionOptionSurfaceCall(
            mode,
            () => undefined,
            () => structuredTransport.optionsSurface.setOption('interactionMode', mode)
          )
        }
        setDraft(next.draft)
        if (input) {
          writeNativeChatComposerText(input, next.draft, next.caret)
        }
        setCaret(next.caret)
        if (!modePick) {
          setEntered(true)
        }
      },
    [
      agent,
      caret,
      draft,
      setCaret,
      setDraft,
      setEntered,
      structuredTransport,
      textareaRef,
      threadGoal
    ]
  )

  const setGoal = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      if (!structuredTransport) {
        return
      }
      submitComposerGoal({
        draft,
        draftScopeKey,
        imageCount: imageAttachments.length,
        intent,
        structuredTransport,
        threadGoal,
        sendStructured,
        setEntered,
        setCaret
      })
    },
    [
      draft,
      draftScopeKey,
      imageAttachments.length,
      sendStructured,
      setCaret,
      setEntered,
      structuredTransport,
      threadGoal
    ]
  )

  const send = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      if (orcaCommands?.consume(draft)) {
        return
      }
      if (held) {
        if (heldReason) {
          reportedMentionHold.current = true
          structuredTransport?.onError(heldReason, { refusedWhile: 'mentionHold' })
        }
        return
      }
      if (
        structuredTransport &&
        !admitNativeChatPastedText(draftScopeKey, draft, structuredTransport.onError)
      ) {
        return
      }
      if (nativeChatImagesHoldSend(imageAttachments)) {
        return
      }
      if (bashActive && structuredTransport?.runUserBash) {
        if (disabled) {
          return
        }
        if (structuredTransport.sendBlockedReason) {
          structuredTransport.onError(structuredTransport.sendBlockedReason)
          return
        }
        void submitComposerUserBash(
          structuredTransport,
          bashParsed.command,
          imageAttachments.length,
          () => {
            setDraft('')
            setCaret(0)
          }
        )
        return
      }
      if (
        bashParsed.active &&
        structuredTransport &&
        structuredTransport.runUserBash === undefined
      ) {
        structuredTransport.onError(nativeChatComposerBashUnsupportedNotice())
        return
      }
      if (threadGoal && structuredTransport && isBareStructuredAgentSessionGoalCommand(draft)) {
        setDraft('')
        setCaret(0)
        setEntered(true)
      } else if (active) {
        if (!disabled) {
          setGoal(intent)
        }
      } else if (!structuredTransport) {
        sendPty()
      } else if (!disabled && draft.trim() === '' && imageAttachments.length === 0) {
        submitEmpty?.()
      } else if (!disabled) {
        if (intent) {
          sendStructured(draft, imageAttachments, intent)
        } else {
          sendStructured(draft, imageAttachments)
        }
      }
    },
    [
      active,
      bashActive,
      bashParsed.active,
      bashParsed.command,
      submitEmpty,
      orcaCommands,
      disabled,
      draft,
      draftScopeKey,
      held,
      heldReason,
      imageAttachments,
      sendPty,
      sendStructured,
      setCaret,
      setDraft,
      setEntered,
      setGoal,
      structuredTransport,
      threadGoal
    ]
  )

  const exit = useCallback(() => setEntered(false), [setEntered])
  const goalMode = useMemo(() => ({ active, exit, interceptPick }), [active, exit, interceptPick])
  const bashMode = useMemo(
    () => ({
      active: bashParsed.active,
      toggle: () => setBashToggled((value) => !value),
      exit: () => setBashToggled(false)
    }),
    [bashParsed.active, setBashToggled]
  )
  const commandText = structuredTransport
    ? resolveNativeChatPastedText(draftScopeKey, draft)
    : draft
  const messageDelivery =
    !bashActive &&
    !(active && threadGoal !== undefined) &&
    !orcaCommands?.matchesDraft(draft) &&
    !(
      structuredTransport &&
      !promptHasInteractionModeSkill(
        args.agent ?? '',
        commandText,
        readNativeChatComposerDraft(draftScopeKey).document
      ) &&
      isStructuredAgentSessionHostCommand(
        commandText,
        threadGoal !== undefined,
        args.agent,
        structuredTransport.optionSnapshot,
        structuredTransport.mcpPanel !== undefined
      )
    )
  return { send, goalMode, bashMode, messageDelivery }
}
