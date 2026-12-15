import { restoreManagedDataAccountEnvironment } from '../../../shared/agent-launch/environment/managed-data-account-environment'
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { PARENT_AGENT_SESSION_STAMP_ENV_KEYS } from '../../../shared/agent-launch/startup/parent-agent-session-env'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV
} from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../../shared/agent-launch/environment/structured-session-marker'
import { ORCAD_SERVER_LAUNCH_ENV_KEYS } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'

const HUMAN_BASH_ENV_ALLOWLIST_COMMON = new Set(
  (
    'HOME USER LOGNAME SHELL PATH LANG LANGUAGE TERM COLORTERM TMPDIR TMP TEMP TZ ' +
    'DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR ' +
    'XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_DATA_DIRS ' +
    'XDG_CONFIG_DIRS XDG_SESSION_TYPE XDG_CURRENT_DESKTOP SSH_AUTH_SOCK SSH_AGENT_PID ' +
    'GPG_AGENT_INFO GPG_TTY EDITOR VISUAL PAGER ZDOTDIR __CF_USER_TEXT_ENCODING'
  ).split(' ')
)

const HUMAN_BASH_ENV_ALLOWLIST_WIN32 = new Set(
  (
    'SYSTEMROOT WINDIR COMSPEC PATHEXT OS SYSTEMDRIVE USERPROFILE HOMEDRIVE HOMEPATH ' +
    'USERNAME USERDOMAIN USERDOMAIN_ROAMINGPROFILE COMPUTERNAME APPDATA LOCALAPPDATA ' +
    'PROGRAMDATA ALLUSERSPROFILE PUBLIC PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 ' +
    'COMMONPROGRAMFILES COMMONPROGRAMFILES(X86) COMMONPROGRAMW6432 NUMBER_OF_PROCESSORS ' +
    'PROCESSOR_ARCHITECTURE PROCESSOR_IDENTIFIER PROCESSOR_LEVEL PROCESSOR_REVISION PSMODULEPATH'
  ).split(' ')
)

const MANAGED_DATA_ACCOUNT_ENV_KEYS = new Set([
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB',
  'ORCA_DATA_ACCOUNT_PROVIDER',
  'ORCA_DATA_ACCOUNT_DATA_HOME',
  'ORCA_DATA_ACCOUNT_STATE_HOME',
  'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
])

const LOCALE_ENV_KEY_RE = /^LC_[A-Z0-9_]+$/
const DISALLOWED_HUMAN_BASH_ENV_KEY_RE =
  /^ORCA_|(?:^|_)(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|COOKIE|CREDENTIALS?)(?:$|_)/i

export const HUMAN_BASH_ENV_KEYS_TO_DELETE: readonly string[] = [
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV,
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ORCA_STRUCTURED_SESSION_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  ...PARENT_AGENT_SESSION_STAMP_ENV_KEYS,
  ...ORCAD_SERVER_LAUNCH_ENV_KEYS,
  ...(
    'ORCA_AGENT_LAUNCH_TOKEN ORCA_AGENT_HOOK_PORT ORCA_AGENT_HOOK_TOKEN ORCA_AGENT_HOOK_ENV ' +
    'ORCA_AGENT_HOOK_VERSION ORCA_AGENT_HOOK_TRANSPORT ORCA_AGENT_HOOK_ENDPOINT ' +
    'ORCA_AGENT_HOOK_NODE ORCA_AGENT_HOOK_OPENCODE_TUI ORCA_AGENT_HOOKS_DISABLED ' +
    'ORCA_AGENT_TEAMS_TEAM_ID ORCA_AGENT_TEAMS_SHIM_BIN ORCA_AGENT_TEAMS_SHIM_DIR ' +
    'ORCA_TERMINAL_HANDLE ORCA_PANE_KEY ORCA_TAB_ID ORCA_WORKTREE_ID ORCA_WORKSPACE_ID ' +
    'ORCA_PROJECT_GROUP_ID ORCA_WORKSPACE_ROOT CODEX_HOME ORCA_CODEX_HOME ' +
    'ORCA_CODEX_LAUNCH_PREFLIGHT CLAUDE_CONFIG_DIR ORCA_OPENCODE_CONFIG_DIR ' +
    'ORCA_OPENCODE_SOURCE_CONFIG_DIR PI_NO_PTY ORCA_PI_SOURCE_AGENT_DIR ORCA_PI_PREFILL ' +
    'ORCA_SHELL_FEATURES ORCA_HISTFILE ELECTRON_RUN_AS_NODE BUN_BE_BUN'
  ).split(' ')
]

export function isAllowedHumanBashEnvKey(
  key: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (DISALLOWED_HUMAN_BASH_ENV_KEY_RE.test(key)) {
    return false
  }
  if (platform === 'win32') {
    const upper = key.toUpperCase()
    return (
      HUMAN_BASH_ENV_ALLOWLIST_COMMON.has(upper) ||
      HUMAN_BASH_ENV_ALLOWLIST_WIN32.has(upper) ||
      LOCALE_ENV_KEY_RE.test(upper)
    )
  }
  return HUMAN_BASH_ENV_ALLOWLIST_COMMON.has(key) || LOCALE_ENV_KEY_RE.test(key)
}

function hasEnvKey(env: Record<string, string>, key: string, caseInsensitive: boolean): boolean {
  if (!caseInsensitive) {
    return Object.hasOwn(env, key)
  }
  const upper = key.toUpperCase()
  return Object.keys(env).some((candidate) => candidate.toUpperCase() === upper)
}

/** Builds an allowlist-based human-shell environment without Orca, agent, overlay, or secret vars. */
export function buildHumanBashEnvironment(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const sourceEnv: Record<string, string | undefined> = {}
  const caseInsensitive = platform === 'win32'
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue
    }
    const upper = key.toUpperCase()
    const normalizedKey = caseInsensitive && MANAGED_DATA_ACCOUNT_ENV_KEYS.has(upper) ? upper : key
    sourceEnv[normalizedKey] = value
  }
  restoreManagedDataAccountEnvironment(sourceEnv)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && isAllowedHumanBashEnvKey(key, platform)) {
      env[key] = value
    }
  }
  removeChromiumDisabledSessionBus(env)
  if (!hasEnvKey(env, 'TERM', caseInsensitive)) {
    env.TERM = 'xterm-256color'
  }
  if (!hasEnvKey(env, 'COLORTERM', caseInsensitive)) {
    env.COLORTERM = 'truecolor'
  }
  if (!hasEnvKey(env, 'LANG', caseInsensitive)) {
    env.LANG = 'en_US.UTF-8'
  }
  return env
}
