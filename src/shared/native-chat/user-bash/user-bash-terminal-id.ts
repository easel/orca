export const USER_BASH_TERMINAL_ID_PREFIX = 'orca-user-bash-'

export function isUserBashTerminalId(id: string | null | undefined): boolean {
  return (
    id?.startsWith(USER_BASH_TERMINAL_ID_PREFIX) === true ||
    id?.startsWith(`term_${USER_BASH_TERMINAL_ID_PREFIX}`) === true
  )
}
