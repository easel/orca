import { FitAddon } from '@xterm/addon-fit'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Square, SquareTerminal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { composeActiveTerminalTheme } from '@/components/terminal-pane/appearance/terminal-appearance'
import { createIpcPtyTransport } from '@/components/terminal-pane/pty-transport/ipc/pty-transport'
import { TERMINAL_INTERRUPT_INPUT } from '@/components/terminal-pane/input/keyboard/xterm-bypass-policy'
import { useNativeChatElapsedSeconds } from '../conversation/turns/use-native-chat-elapsed-seconds'
import {
  buildPreviewLiveAppearanceOptions,
  buildPreviewTerminalOptions
} from '@/components/standalone-terminal/rendering/preview-terminal-options'
import { openStandaloneTerminal } from '@/components/standalone-terminal/open-standalone-terminal'
import { syncPreviewTerminalLigatures } from '@/components/standalone-terminal/rendering/preview-terminal-ligatures'
import { formatNativeChatDuration } from '../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { cn } from '@/lib/class-names'
import { useEffectiveMacOptionAsAlt } from '@/lib/keyboard-layout/use-effective-mac-option-as-alt'
import {
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { useAppStore } from '@/store/index'
import { usePluginFontLoadKey } from '@/store/plugins/appearance/plugin-fonts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { NativeChatComposerBashMode } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatComposerGoalMode } from '../composer/submit/use-native-chat-composer-submit'
import { nativeChatComposerPlaceholder } from '../composer/controls/native-chat-composer-placeholder'
import type { NativeChatAfterStopSend } from '../composer/submit/native-chat-composer-target'
import type { Terminal } from '@xterm/xterm'
import type { PtyTransport } from '@/components/terminal-pane/pty-transport/pty-transport-types'
import type { StandaloneTerminal } from '@/components/standalone-terminal/open-standalone-terminal'

const DOCK_ROWS = 14
const SCROLLBACK_ROWS = 1_000

export type ActiveUserBashRun = {
  runId: string
  ptyId: string
  command: string
  startedAt: number
  target: RuntimeClientTarget
}

export function NativeChatUserBashDock({
  run,
  onExited,
  onDismiss
}: {
  run: ActiveUserBashRun
  onExited: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const transportRef = useRef<PtyTransport | null>(null)
  const elapsed = useNativeChatElapsedSeconds(run.startedAt, true)
  const settings = useAppStore((state) => state.settings)
  const terminalFontLoadKey = usePluginFontLoadKey(settings?.terminalFontFamily)
  const systemPrefersDark = useSystemPrefersDark()
  const forcedColors = useForcedColorsPalette()
  const macOptionAsAlt = useEffectiveMacOptionAsAlt(settings?.terminalMacOptionAsAlt)
  const settingsRef = useRef(settings)
  const macOptionAsAltRef = useRef(macOptionAsAlt)
  const onExitedRef = useRef(onExited)
  const onDismissRef = useRef(onDismiss)
  const [ptyLive, setPtyLive] = useState(false)
  useLayoutEffect(() => {
    settingsRef.current = settings
    macOptionAsAltRef.current = macOptionAsAlt
    onExitedRef.current = onExited
    onDismissRef.current = onDismiss
  }, [settings, macOptionAsAlt, onExited, onDismiss])

  useEffect(() => {
    setPtyLive(false)
    const container = containerRef.current
    if (!container || run.target.kind !== 'local') {
      return
    }
    let disposed = false
    let standalone: StandaloneTerminal | null = null
    let terminal: Terminal | null = null
    let fit: FitAddon | null = null
    let observer: ResizeObserver | null = null
    let resizeSub: { dispose: () => void } | null = null
    const transport = createIpcPtyTransport()
    transportRef.current = transport
    const mountSettings = settingsRef.current
    const appearance = mountSettings
      ? resolveEffectiveTerminalAppearance(mountSettings, systemPrefersDark, forcedColors)
      : { theme: null, mode: 'dark' as const, forcedColors: false }
    const theme =
      mountSettings && appearance.theme
        ? composeActiveTerminalTheme(
            appearance.theme,
            terminalSettingsUnderForcedColors(mountSettings, appearance)
          )
        : null
    const kittyKeyboardModes = new TerminalKittyKeyboardModeTracker({ kittyKeyboard: false })

    if (!disposed && container) {
      standalone = openStandaloneTerminal({
        container,
        options: buildPreviewTerminalOptions({
          settings: settingsRef.current,
          terminalInput: null,
          macOptionIsMeta: macOptionAsAltRef.current === 'true',
          theme,
          appearance: { mode: appearance.mode, forcedColors: appearance.forcedColors },
          cols: 80,
          rows: DOCK_ROWS,
          scrollback: SCROLLBACK_ROWS
        }),
        kittyKeyboardModes,
        sessionKey: run.ptyId,
        sendInput: (data) => transport.sendInput(data, 'driving'),
        answersQueries: true,
        getSettings: () => settingsRef.current,
        getMacOptionAsAlt: () => macOptionAsAltRef.current,
        getTerminalInput: () => null
      })
      if (standalone) {
        terminal = standalone.terminal
        terminalRef.current = terminal
        fit = new FitAddon()
        terminal.loadAddon(fit)
        const resize = (): void => {
          if (container.offsetWidth > 0 && container.offsetHeight > 0) {
            fit?.fit()
            if (terminal && transport.isConnected()) {
              transport.resize(terminal.cols, terminal.rows, { claim: true })
            }
          }
        }
        resize()
        observer = new ResizeObserver(resize)
        observer.observe(container)
        resizeSub = terminal.onResize(({ cols, rows }) => {
          if (transport.isConnected()) {
            transport.resize(cols, rows, { claim: true })
          }
        })
        transport.attach({
          existingPtyId: run.ptyId,
          cols: terminal.cols,
          rows: terminal.rows,
          callbacks: {
            onData: (data) => {
              standalone?.write(data, { live: true })
            },
            onReplayData: (data) => {
              standalone?.write(data, { live: false })
            },
            onConnect: () => {
              if (!disposed) {
                setPtyLive(true)
              }
              resize()
              terminal?.focus()
            },
            onWriteUnavailable: () => {
              if (!disposed) {
                setPtyLive(false)
              }
            },
            onExit: () => {
              if (!disposed) {
                setPtyLive(false)
              }
              onExitedRef.current()
            }
          }
        })
        terminal.focus()
      } else if (!disposed) {
        setPtyLive(false)
      }
    }

    return () => {
      disposed = true
      observer?.disconnect()
      resizeSub?.dispose()
      transport.destroy?.()
      transportRef.current = null
      standalone?.dispose()
      standalone = null
      terminal = null
      terminalRef.current = null
      fit = null
    }
  }, [run.ptyId, run.runId, run.target, forcedColors, systemPrefersDark])

  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) {
      return
    }
    const appearance = settings
      ? resolveEffectiveTerminalAppearance(settings, systemPrefersDark, forcedColors)
      : { theme: null, mode: 'dark' as const, forcedColors: false }
    const theme =
      settings && appearance.theme
        ? composeActiveTerminalTheme(
            appearance.theme,
            terminalSettingsUnderForcedColors(settings, appearance)
          )
        : null
    Object.assign(
      terminal.options,
      buildPreviewLiveAppearanceOptions(settings, macOptionAsAlt === 'true', theme, appearance)
    )
    syncPreviewTerminalLigatures(terminal, settings)
  }, [settings, terminalFontLoadKey, systemPrefersDark, forcedColors, macOptionAsAlt])

  const stop = (): void => {
    transportRef.current?.sendInput(TERMINAL_INTERRUPT_INPUT, 'driving')
  }

  return (
    <div
      data-native-chat-user-bash-dock=""
      data-native-chat-dock-pinned=""
      className="native-chat-composer-gutter pointer-events-auto pb-2"
    >
      <div
        className={cn(
          'native-chat-composer-card mx-auto max-w-(--chat-content-max-width) overflow-hidden rounded-xl border border-chat-composer-border bg-chat-canvas shadow-xs'
        )}
      >
        <div className="flex items-center gap-2 border-b border-chat-composer-border/80 px-3 py-1.5 text-xs text-chat-foreground-faint">
          <span className="min-w-0 flex-1 truncate font-mono text-chat-foreground-strong">
            <span className="text-chat-foreground-faint">$</span> {run.command}
          </span>
          <span className="shrink-0 tabular-nums">{formatNativeChatDuration(elapsed, t)}</span>
          {ptyLive ? (
            <Button
              type="button"
              variant="composer-secondary"
              size="xs"
              onClick={stop}
              className="shrink-0"
            >
              <Square className="mr-1 size-3 fill-current" />
              {t('components.native-chat.bash.stop', 'Stop (Ctrl-C)')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="composer-secondary"
              size="xs"
              onClick={() => onDismissRef.current()}
              className="shrink-0"
            >
              <X className="mr-1 size-3" />
              {t('components.native-chat.bash.dismiss', 'Dismiss')}
            </Button>
          )}
        </div>
        <div
          ref={containerRef}
          className="h-[clamp(calc(12lh+0.25rem),calc(14lh+0.25rem),calc(16lh+0.25rem))] overflow-hidden px-1 py-1"
        />
      </div>
    </div>
  )
}

const nativeChatComposerBashCardClass =
  'border-foreground/15 bg-foreground/[0.03] dark:border-foreground/20 dark:bg-foreground/[0.06]'

export function nativeChatComposerEditorPlaceholder(args: {
  launchPrompt?: { placeholder: string }
  editSession?: { cancel: () => void }
  goalMode?: NativeChatComposerGoalMode
  bashField: ReturnType<typeof nativeChatComposerBashFieldProps>
  placeholderHint?: string
  suggestion?: string
  idleHint?: string
  hasPty: boolean
  canSend: boolean
  afterStop?: NativeChatAfterStopSend
  t: Translate
}): string {
  if (args.launchPrompt) {
    return args.launchPrompt.placeholder
  }
  if (args.editSession) {
    return args.t('components.native-chat.queuedMessages.editMessage', 'Edit message')
  }
  if (args.goalMode?.active) {
    return args.t(
      'components.native-chat.goal.placeholder',
      'Describe your goal, define measurable outcomes for best results'
    )
  }
  return (
    args.bashField.placeholder ??
    args.placeholderHint ??
    args.suggestion ??
    args.idleHint ??
    nativeChatComposerPlaceholder(args.hasPty, args.canSend, args.afterStop, args.t)
  )
}

export function nativeChatComposerBashFieldProps(
  goalMode: NativeChatComposerGoalMode | undefined,
  bashMode: NativeChatComposerBashMode | undefined,
  t: Translate
): {
  altMode: boolean
  dockPinnedBash: '' | undefined
  shellCard: string | null
  placeholder: string | undefined
} {
  const altMode = goalMode?.active === true || bashMode?.active === true
  return {
    altMode,
    dockPinnedBash: bashMode?.active ? '' : undefined,
    shellCard: bashMode?.active ? nativeChatComposerBashCardClass : null,
    placeholder: bashMode?.active
      ? t('components.native-chat.bash.placeholder', 'Shell command')
      : undefined
  }
}

export function NativeChatComposerBashToggle({
  bashMode
}: {
  bashMode: NativeChatComposerBashMode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-pressed={bashMode.active}
          aria-label={
            bashMode.active
              ? t('components.native-chat.bash.exitMode', 'Exit Bash Mode')
              : t('components.native-chat.bash.enterMode', 'Bash Mode')
          }
          onClick={bashMode.active ? bashMode.exit : bashMode.toggle}
          className="pointer-coarse:size-11 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
        >
          <SquareTerminal className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {bashMode.active
          ? t('components.native-chat.bash.exitMode', 'Exit Bash Mode')
          : t('components.native-chat.bash.enterMode', 'Bash Mode')}
      </TooltipContent>
    </Tooltip>
  )
}
