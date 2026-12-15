import type { NativeChatBotCardFields } from '../bot-cards/native-chat-bot-card-fields'
import type { UserBashJournalRecord } from './user-bash-journal-item'

export type NativeChatUserBashTextBlockFields = {
  userBash?: UserBashJournalRecord
  userBashCleared?: true
}

export type NativeChatTextBlockExtraFields = NativeChatBotCardFields &
  NativeChatUserBashTextBlockFields
