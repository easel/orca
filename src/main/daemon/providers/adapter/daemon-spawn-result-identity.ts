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
): Partial<PtySpawnResult> & { pendingEscapeTailAnsi?: string } {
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
    ...(reattachSnapshot.lastTitle ? { lastTitle: reattachSnapshot.lastTitle } : {}),
    ...(reattachSnapshot.pendingEscapeTailAnsi
      ? { pendingEscapeTailAnsi: reattachSnapshot.pendingEscapeTailAnsi }
      : {})
  }
}

export function recordPendingOneShotData(
  operations: Iterable<Pick<PendingDaemonSpawnOperation, 'oneShotOutputBySessionId'>> | undefined,
  sessionId: string,
  data: string
): void {
  if (!operations || data.length === 0) {
    return
  }
  for (const operation of operations) {
    if (operation.oneShotOutputBySessionId) {
      const chunks = operation.oneShotOutputBySessionId.get(sessionId) ?? []
      chunks.push(data)
      operation.oneShotOutputBySessionId.set(sessionId, chunks)
    }
  }
}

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
      ...(exit.cause ? { cause: exit.cause } : {})
    })
    operation.exitsBySessionId.set(sessionId, exits)
  }
}

export function buildDaemonEarlyExitSpawnResult(
  sessionId: string,
  result: CreateOrAttachResult,
  matchingExit: Omit<DaemonPtyRouterExitEvent, 'id'>,
  operation: Pick<PendingDaemonSpawnOperation, 'oneShotOutputBySessionId'>
): PtySpawnResult {
  const snapshotFields = result.snapshot
    ? daemonReattachSnapshotFields(result.snapshot, undefined)
    : undefined
  const bufferedOutput = operation.oneShotOutputBySessionId?.get(sessionId)?.join('')
  const earlySnapshotFields = (() => {
    if (snapshotFields) {
      if (!bufferedOutput) {
        return snapshotFields
      }
      const { pendingEscapeTailAnsi, ...restSnapshotFields } = snapshotFields
      return {
        ...restSnapshotFields,
        snapshot: `${snapshotFields.snapshot ?? ''}${pendingEscapeTailAnsi ?? ''}${bufferedOutput}`
      }
    }
    return operation.oneShotOutputBySessionId ? { snapshot: bufferedOutput ?? '' } : {}
  })()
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
