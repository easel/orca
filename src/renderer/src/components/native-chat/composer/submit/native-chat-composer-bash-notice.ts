import { translate } from '@/i18n/i18n'

export function nativeChatComposerBashUnsupportedNotice(): string {
  return translate(
    'components.native-chat.bash.notSupported',
    'Bash Mode is not supported on this target.'
  )
}
