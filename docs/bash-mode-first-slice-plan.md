# Bash Mode (`! <cmd>`) — First-Slice Plan

**Scope:** Local-only Structured Agent Sessions. Leading `!` or toolbar toggle spawns a docked interactive PTY (`surfaceOwner: false`, user shell, allowlist-based human env without Orca/agent/project tokens) in `NativeChatDock`, captures PTY output only via `HeadlessEmulator` (never stdin) + exit code, caps injected context at 16 KB while spilling full normalized output to a mode-`0600` file, writes a `userBash` journal item with an **Exclude** control, and injects unread non-excluded items into the next human turn via `structuredAgentSessionRideAlong`. **Invariant:** never parse `!` in `agentSession.send`, `host.send`, or `terminal.send`.

> **Scope: local-only:** The first slice admits only the local desktop renderer (see `src/main/runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate.ts`, commit `b0f6832c6fc`); remote desktops and non-local callers are refused by design. Remote UI authorization is a later, separately reviewed design.

## Job 1 — Human-UI-Only IPC & RPC Security Gate + Refusal Tests

- **Goal:** Land the fail-closed trust boundary before any shell code exists: require a `full`-trust host window on desktop IPC (`runtime:call`, backend forwarder, `runtimeEnvironments:call`) and a local desktop person caller on RPC; refuse remote, CLI, agent, mobile, bot-share, orchestration, plugin, and companion callers.
- **Files (5):** `src/main/runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate.ts` _(new)_, `src/main/ipc/runtime.ts`, `src/main/ipc/runtime-client/backend-runtime-forwarding.ts`, `src/main/ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers.ts`, `src/main/runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate.test.ts` _(new)_.
- **Interface:** `HUMAN_ONLY_RPC_METHODS: ReadonlySet<string>` (`'agentSession.startUserBash'`, `'agentSession.excludeUserBash'`); `assertFullTrustDesktopIpcSender(event, method): void`; `requireHumanDesktopRpcCaller(ctx): void`.
- **Focused test:** `pnpm test src/main/runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate.test.ts --maxWorkers=2`
- **Risks:** `if (registered && registered.trust !== 'full')` fails _open_ when `windowOfSender` is `undefined`—require `isHostWindowDocument(event) && registered?.trust === 'full'`. Missing `backend-runtime-forwarding.ts` leaves utility-process IPC ungated. Never add to `MOBILE_RPC_METHOD_ALLOWLIST`.

## Job 2 — One-Shot User-Shell PTY Launch & Human Env Isolation

- **Goal:** Add one-shot command launch to `TerminalHost` (`surfaceOwner: false`, `<userShell> -c <cmd>` on Unix; PowerShell `-Command`, Git Bash `-lc`, or `wsl.exe -d <distro> -- sh -lc` on Windows) in `taskFolderRoot ?? path` with human env stripped of agent tokens and overlays.
- **Files (5):** `src/main/daemon/pty-subprocess/pty-subprocess.ts`, `src/main/daemon/pty-subprocess/shell-launch-plan.ts`, `src/main/runtime/terminal/launch/terminal-create-options.ts`, `src/main/native-chat/user-bash/user-bash-pty-launch.ts` _(new)_, `src/main/native-chat/user-bash/user-bash-pty-launch.test.ts` _(new)_.
- **Interface:** `PtySubprocessOptions.oneShotCommand?: string`; `TerminalCreateOptions.oneShotCommand?: string`; `HUMAN_BASH_ENV_KEYS_TO_DELETE` (`ORCA_AGENT_SESSION_ID`, `ORCA_AGENT_LAUNCH_TOKEN`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `PI_NO_PTY`); `launchUserBashPty(runtime, { workspaceId, command, cols?, rows? }): Promise<{ ptyId, handle, cwd, shell }>`.
- **Focused test:** `pnpm test src/main/native-chat/user-bash/user-bash-pty-launch.test.ts --maxWorkers=2`
- **Risks:** Reusing `TerminalCreateOptions.command` keeps an interactive login shell open instead of exiting with the command's exit code. Leaking `ORCA_AGENT_*` tokens lets user commands authenticate as agent workers. Folder workspaces must resolve `taskFolderRoot ?? path`.

## Job 3 — Output-Only Headless Capture, 16 KB Cap & Mode-0600 Spill File

- **Goal:** Capture PTY slave output only (never stdin—echo-off passwords stay safe), hold `HeadlessEmulator` through exit, drain `writeChain`, read ANSI-clean normal-buffer text + `usedAlternateScreen` + `lastExitCode`, cap context at 16 KB (head+tail), and stream full normalized output to a mode-`0600` file.
- **Files (5):** `src/main/runtime/terminal/output/headless-buffer-snapshot.ts`, `src/shared/native-chat/user-bash/user-bash-limits.ts` _(new)_, `src/main/native-chat/user-bash/user-bash-spill.ts` _(new)_, `src/main/native-chat/user-bash/user-bash-capture.ts` _(new)_, `src/main/native-chat/user-bash/user-bash-capture.test.ts` _(new)_.
- **Interface:** `USER_BASH_CONTEXT_MAX_BYTES = 16_384`; `capUserBashOutput(text, maxBytes?): AgentJournalBoundedPayload`; `readHeadlessNormalBufferText(ptyId): Promise<{ lines: string[]; usedAlternateScreen: boolean } | null>`; `UserBashCaptureResult`; `attachUserBashCapture(runtime, args): { dispose: () => void }`.
- **Focused test:** `pnpm test src/main/native-chat/user-bash/user-bash-capture.test.ts --maxWorkers=2`
- **Risks:** Reading before `await state.writeChain` drops tail lines (acquire `holdHeadlessTerminalThroughExit(ptyId)` before exit; release in `finally`). Reading `buffer.active` leaks TUI alt-screen frames—read `buffer.normal`. Spill files must use `ensureOwnedTempStagingRoot` + `open(..., 'wx', 0o600)`.

## Job 4 — `userBash` Journal Item, Ride-Along Injection & Handoff Guard

- **Goal:** Persist `userBash` as an additive `AgentJournalPlainStatusItem` (no schema bump, mirrors `AutomationResultNote`), inject unread non-excluded runs once ahead of the next human turn via `structuredAgentSessionRideAlong`, and filter excluded/unread runs from `buildAgentSessionHandoffContext`.
- **Files (5):** `src/shared/native-chat/user-bash/user-bash-journal-item.ts` _(new)_, `src/main/native-chat/agent-session-wire/structured-agent-session-user-bash-ride-along.ts` _(new)_, `src/main/native-chat/agent-session-wire/structured-agent-session-ride-along.ts`, `src/shared/native-chat/transcript/agent-session-handoff-context.ts`, `src/main/native-chat/agent-session-wire/structured-agent-session-user-bash-ride-along.test.ts` _(new)_.
- **Interface:** `USER_BASH_PRESENTATION = 'user-bash'`; `UserBashJournalRecord` (`runId`, `ptyId`, `command`, `cwd`, `state`, `exitCode`, `startedAt`, `completedAt?`, `output?`, `spillPath?`, `usedAlternateScreen?`, `excluded?`, `readWith?`); `userBashBody(r)` / `userBashOf(body)`; `carriedUserBashItems`, `markUserBashItemsRead`, `userBashRideAlong`.
- **Focused test:** `pnpm test src/main/native-chat/agent-session-wire/structured-agent-session-user-bash-ride-along.test.ts --maxWorkers=2`
- **Risks:** `prioritizeConversation` reads every `NativeChatTextBlock`—skipping `excluded` and unread `userBash` rows prevents secret leaks and duplication on harness switch/catch-up. Must respect `/clear` (`contextFloor()`), `refusedBeforeWrite`, `sendCarriesRideAlong`, and ACP `withEscapedCommands`.

## Job 5 — Gated `agentSession.startUserBash` & `agentSession.excludeUserBash` RPC Methods

- **Goal:** Register both human-only RPC methods in `STRUCTURED_AGENT_SESSION_METHODS` behind `requireHumanDesktopRpcCaller` and `"refused"` in `teammate-method-classes.json`, wiring launch + capture + journal append/exclude without ever calling `host.send()`. Register the method through the real method registry and test the gate through that registration.
- **Files (5):** `src/shared/rpc-contract/structured-agent-session/structured-agent-session-user-bash-params.ts` _(new)_, `src/main/runtime/rpc/methods/structured-sessions/user-bash/structured-agent-session-user-bash.ts` _(new)_, `src/main/runtime/rpc/methods/structured-sessions/structured-agent-session.ts`, `src/main/runtime/rpc/callers/teammate-method-classes.json`, `src/main/runtime/rpc/methods/structured-sessions/user-bash/structured-agent-session-user-bash.test.ts` _(new)_.
- **Interface:** `StartUserBashParams = z.strictObject({ sessionId, command, cols?, rows? })` → `{ runId, ptyId, handle, cwd }`; `ExcludeUserBashParams = z.strictObject({ sessionId, runId, excluded })` → `{ runId, excluded }`; `STRUCTURED_AGENT_SESSION_USER_BASH_METHODS`.
- **Focused test:** `pnpm test src/main/runtime/rpc/methods/structured-sessions/user-bash/structured-agent-session-user-bash.test.ts src/main/bots/team-share/teammate-rules.test.ts --maxWorkers=2`
- **Risks:** Omitting methods from `"refused"` in `teammate-method-classes.json` fails `teammate-rules.test.ts` or exposes shell access to teammates. Derive `workspaceId` strictly from `requireSessionHost(ctx, sessionId)`, never client input. Never call `host.send()` on exit.

## Job 6 — Composer `!` Mode, Autocomplete Suppression & Submit Interception

- **Goal:** Detect Bash Mode from leading `!` or toggle state, suppress `/`, `$`, and `@` autocomplete menus while active, and intercept explicit submit in `useNativeChatComposerSubmit` before `orcaCommands.consume` / `sendStructured` (blocking images, allowing while `isWorking`, never auto-running on paste/draft-restore).
- **Files (5):** `src/shared/native-chat/input/composer/native-chat-composer-autocomplete.ts`, `src/shared/native-chat/input/composer/native-chat-composer-autocomplete.test.ts`, `src/renderer/src/components/native-chat/composer/submit/native-chat-structured-composer-transport.ts`, `src/renderer/src/components/native-chat/composer/submit/use-native-chat-composer-submit.ts`, `src/renderer/src/components/native-chat/composer/submit/use-native-chat-composer-submit.test.tsx`.
- **Interface:** `LEADING_BASH_TRIGGER = /^\s*!(.*)$/s`; `parseComposerBashCommand(draft, toggled): { active: boolean; command: string }`; `NativeChatStructuredComposerTransport.runUserBash?: (cmd: string) => Promise<void> | void`; `NativeChatComposerBashMode = { active: boolean; toggle: () => void; exit: () => void }`.
- **Focused test:** `pnpm test src/shared/native-chat/input/composer/native-chat-composer-autocomplete.test.ts src/renderer/src/components/native-chat/composer/submit/use-native-chat-composer-submit.test.tsx --maxWorkers=2`
- **Risks:** Unsuppressed autocomplete hijacks `/usr/bin` or `$VAR`. Auto-running on paste or draft-handoff creates a paste-jacking vector; require explicit `Enter` (`!isComposing()`) or Run click.

## Job 7 — Composer Toolbar Toggle & Docked Interactive PTY Panel

- **Goal:** Add the `aria-pressed` shell toggle button + Bash Mode composer styling, and mount `NativeChatUserBashDock` (compact xterm.js, ~12–16 rows, `$ <cmd>` header, timer, **Stop (`Ctrl-C`)**) inside `NativeChatStructuredDockFooter` using `createIpcPtyTransport` (local-only first slice).
- **Files (5):** `src/renderer/src/components/native-chat/composer/NativeChatComposerPane.tsx`, `src/renderer/src/components/native-chat/composer/editor/NativeChatComposerField.tsx`, `src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx`, `src/renderer/src/components/native-chat/user-bash/NativeChatUserBashDock.tsx` _(new)_, `src/renderer/src/components/native-chat/pane/dock/NativeChatStructuredDockFooter.tsx`.
- **Interface:** `ActiveUserBashRun = { runId: string; ptyId: string; command: string; startedAt: number; target: RuntimeClientTarget }`; `NativeChatUserBashDock({ run, onExited })`; optional `bashMode?: NativeChatComposerBashMode` on field/actions.
- **Focused test:** `pnpm test src/renderer/src/components/native-chat/pane/dock/native-chat-dock-fit.test.ts --maxWorkers=2` (plus `pnpm tc:web`)
- **Risks:** Missing auto-focus blocks immediate `sudo`/TUI input; missing transport/observer teardown leaks PTY subscriptions. Do not enable Bash Mode or attach remote PTY transports for non-local targets (`target.kind === 'environment'`) in the local-only first slice.

## Job 8 — Transcript `userBash` Row, Exclude Control & Structured Session Wiring

- **Goal:** Project `userBash` journal rows into `NativeChatTextBlock`, render a settled transcript card (`$ <cmd>`, exit badge, duration, bounded output, spill hint, **Exclude ×** button) in `NativeChatMessageRow`, and wire `agentSession.startUserBash` / `agentSession.excludeUserBash` in `NativeChatStructuredSession` for local targets only.
- **Files (5):** `src/shared/native-chat/native-chat-types.ts`, `src/shared/agent-session/view/structured-agent-session-status-block.ts`, `src/renderer/src/components/native-chat/user-bash/NativeChatUserBashRow.tsx` _(new, exports `NativeChatUserBashContext`)_, `src/renderer/src/components/native-chat/messages/rows/NativeChatMessageRow.tsx`, `src/renderer/src/components/native-chat/NativeChatStructuredSession.tsx`.
- **Interface:** `NativeChatTextBlock.userBash?: UserBashJournalRecord`; `NativeChatUserBashContext: { exclude: (runId: string, excluded: boolean) => Promise<void> } | null`; `NativeChatUserBashRow({ record, cleared? })`.
- **Focused test:** `pnpm test src/shared/agent-session/view/structured-agent-session-status-block.test.ts --maxWorkers=2` (plus `pnpm tc:web`)
- **Risks:** Showing **Exclude** after `record.readWith !== undefined` misleads users (render "Sent with next message" once consumed). Failing to clear `activeUserBash` when the journal row completes leaves a stale dock open. Gate UI entrypoints to local targets (`target.kind !== 'environment'`) so non-local sessions never invoke local-only user bash RPCs.

## Job 2b — Wire `oneShotCommand` & Human Env Isolation Through the Daemon Spawn Chain

- **Goal:** Forward `TerminalCreateOptions.oneShotCommand` and `TerminalCreateOptions.isolateEnvironment` from `runtime.createTerminal` through the daemon RPC spawn chain down to `createPtySubprocess`, preserving isolation at the final spawn (bypass `buildTerminalWorkspaceEnv` agent-hook injection and `injectTerminalProjectEnv` project runtime secrets, keep `isolateEnvironment: true` intact so `createDaemonPtyEnvironment`/`finalizeDaemonPtyEnvironment` never merge ambient daemon env or reinstate `ORCA_AGENT_HOOK_NODE`, and skip macOS `/usr/bin/login` wrapping on any local-pty fallback if ever wired so child exit status is preserved), scheduled with a Codex review.
- **Intermediate files (8):** `src/main/runtime/terminal/launch/terminal-create.ts`, `src/main/providers/pty/provider-contract.ts`, `src/main/daemon/providers/adapter/daemon-pty-spawn-request.ts`, `src/main/daemon/protocol/daemon-rpc-contract.ts`, `src/main/daemon/server/daemon-terminal-admission.ts`, `src/main/daemon/terminal-host/terminal-host-create-contract.ts`, `src/main/daemon/terminal-host/terminal-host-options.ts`, `src/main/daemon/terminal-host/terminal-host-session-publish.ts`.
