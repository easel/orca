import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { PendingDaemonSpawnOperation } from './daemon-pty-runtime-state'
import { parseTerminalKittyKeyboardFlags } from '../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { withSnapshotCoverage } from './daemon-pty-provider-sequence'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

export function daemonSpawnResultIdentity(
  result: CreateOrAttachResult
): Pick<PtySpawnResult, 'incarnationId' | 'agentSessionEnsure' | 'launchAgent' | 'launchNote'> {
  return {
    ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(result.launchAgent ? { launchAgent: result.launchAgent } : {}),
    ...(result.launchNote !== undefined ? { launchNote: result.launchNote } : {})
  }
}

export function daemonReattachSnapshotFields(
  reattachSnapshot: TerminalSnapshot,
  providerSequence: PtySpawnResult['providerSequence']
): Partial<PtySpawnResult> {
  const isAltScreen = reattachSnapshot.modes.alternateScreen
  const snapshotPrefix = reattachSnapshot.scrollbackAnsi + reattachSnapshot.rehydrateSequences
  const snapshotFrame = reattachSnapshot.snapshotAnsi
  const kittyKeyboardFlags = parseTerminalKittyKeyboardFlags(
    reattachSnapshot.modes.kittyKeyboardFlags
  )
  return {
    snapshot: snapshotPrefix + snapshotFrame,
    snapshotCols: reattachSnapshot.cols,
    snapshotRows: reattachSnapshot.rows,
    ...(isAltScreen && snapshotFrame && reattachSnapshot.frameRestoreAnsi
      ? {
          snapshotPrefixAnsi: snapshotPrefix,
          snapshotFrameAnsi: snapshotFrame,
          snapshotFrameRestoreAnsi: reattachSnapshot.frameRestoreAnsi
        }
      : {}),
    ...(providerSequence
      ? { providerSequence: withSnapshotCoverage(providerSequence, reattachSnapshot) }
      : {}),
    ...(kittyKeyboardFlags !== undefined ? { snapshotKittyKeyboardFlags: kittyKeyboardFlags } : {}),
    ...(reattachSnapshot.terminalOwner
      ? { snapshotTerminalOwner: reattachSnapshot.terminalOwner }
      : {}),
    isAlternateScreen: isAltScreen,
    ...(reattachSnapshot.lastTitle ? { lastTitle: reattachSnapshot.lastTitle } : {})
  }
}

export function recordPendingOneShotData(
  _operations: Iterable<Pick<PendingDaemonSpawnOperation, 'oneShotOutputBySessionId'>> | undefined,
  _sessionId: string,
  _data: string
): void {}

export function recordPendingSpawnExit(
  operations: Iterable<Pick<PendingDaemonSpawnOperation, 'ignoreNextExit' | 'exitsBySessionId'>>,
  sessionId: string,
  exit: Omit<DaemonPtyRouterExitEvent, 'id'>
): void {
  for (const operation of operations) {
    if (operation.ignoreNextExit) {
      operation.ignoreNextExit = false
      continue
    }
    const exits = operation.exitsBySessionId.get(sessionId) ?? []
    exits.push({
      code: exit.code,
      ...(exit.incarnationId ? { incarnationId: exit.incarnationId } : {}),
      ...(exit.cause ? { cause: exit.cause } : {}),
      ...(exit.oneShotOutput !== undefined ? { oneShotOutput: exit.oneShotOutput } : {})
    })
    operation.exitsBySessionId.set(sessionId, exits)
  }
}

export function buildDaemonEarlyExitSpawnResult(
  sessionId: string,
  result: CreateOrAttachResult,
  matchingExit: Omit<DaemonPtyRouterExitEvent, 'id'>,
  _operation: Pick<PendingDaemonSpawnOperation, 'oneShotOutputBySessionId'>
): PtySpawnResult {
  const oneShotOutput = matchingExit.oneShotOutput ?? result.oneShotOutput
  const earlySnapshotFields =
    oneShotOutput !== undefined
      ? { snapshot: oneShotOutput }
      : result.snapshot
        ? daemonReattachSnapshotFields(result.snapshot, undefined)
        : {}
  return {
    id: sessionId,
    exitedBeforeSpawnReply: true,
    exitCode: matchingExit.code,
    ...(matchingExit.cause ? { exitCause: matchingExit.cause } : {}),
    ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
    ...(result.pid !== undefined ? { pid: result.pid } : {}),
    ...earlySnapshotFields,
    ...(result.releaseUsersRecorded ? { releaseUsersRecorded: true as const } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(!result.isNew ? { isReattach: true } : {})
  }
}
