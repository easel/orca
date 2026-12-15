import { normalizeMobileSessionTabSelection } from '../../session-tabs/layout/mobile-session-tab-selection'
import { isUserBashTerminalId } from '../../../../shared/native-chat/user-bash/user-bash-terminal-id'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { dropRetirementProofsForLiveSurfaces } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import { orderMobileSessionTabsByGroups } from './mobile-session-tab-merge'
import { createRuntimeMobileTerminalSurfaceTitles } from './runtime-mobile-terminal-surface-title'
import type {
  RuntimeMobileSessionProjectionHost,
  RuntimeMobileSessionProjectionInput
} from './runtime-mobile-session-projection-contract'

export function sharedMobileSessionSnapshot(
  snapshot: RuntimeMobileSessionTabsSnapshot
): RuntimeMobileSessionTabsSnapshot {
  const tabs = snapshot.tabs.filter(
    (tab) =>
      tab.type !== 'terminal' ||
      (!isUserBashTerminalId(tab.parentTabId) &&
        !isUserBashTerminalId(tab.ptyId) &&
        !Object.values(tab.parentLayout?.ptyIdsByLeafId ?? {}).some(isUserBashTerminalId))
  )
  const retiredTerminalSurfaces = snapshot.retiredTerminalSurfaces?.filter(
    (surface) => !isUserBashTerminalId(surface.parentTabId) && !isUserBashTerminalId(surface.ptyId)
  )
  return { ...snapshot, tabs, retiredTerminalSurfaces }
}

export function finalizeRuntimeMobileSessionTabsResult(
  { snapshot, tabs }: RuntimeMobileSessionProjectionInput,
  host: Pick<
    RuntimeMobileSessionProjectionHost,
    'sanitizeGroups' | 'pruneGroupLayout' | 'collectTabIds' | 'tabs'
  >
): RuntimeMobileSessionTabsResult {
  const disambiguatedTabs = createRuntimeMobileTerminalSurfaceTitles(snapshot.tabs).disambiguate(
    snapshot.worktree,
    tabs,
    host.tabs
  )
  const normalized = normalizeMobileSessionTabSelection({ ...snapshot, tabs: disambiguatedTabs })
  const active = normalized.tabs.find((tab) => tab.isActive) ?? null
  const normalizedTabs = normalized.tabs
  const tabGroups = host.sanitizeGroups(snapshot.tabGroups, normalizedTabs)
  const validGroupIds = new Set(tabGroups?.map((group) => group.id) ?? [])
  const tabGroupLayout =
    snapshot.tabGroupLayout === undefined
      ? undefined
      : host.pruneGroupLayout(snapshot.tabGroupLayout, validGroupIds)
  const activeGroupId =
    snapshot.activeGroupId && validGroupIds.has(snapshot.activeGroupId)
      ? snapshot.activeGroupId
      : (tabGroups?.find((group) =>
          active ? group.tabOrder.some((tabId) => host.collectTabIds([active]).has(tabId)) : false
        )?.id ??
        tabGroups?.[0]?.id ??
        null)
  return {
    worktree: snapshot.worktree,
    publicationEpoch: snapshot.publicationEpoch,
    snapshotVersion: snapshot.snapshotVersion,
    activeGroupId,
    activeTabId: active?.id ?? null,
    activeTabType: active?.type ?? null,
    ...(tabGroups ? { tabGroups } : {}),
    ...(snapshot.tabGroupLayout !== undefined ? { tabGroupLayout } : {}),
    ...(snapshot.retiredTerminalSurfaces
      ? {
          retiredTerminalSurfaces: dropRetirementProofsForLiveSurfaces(
            snapshot.retiredTerminalSurfaces,
            snapshot.tabs
          )
        }
      : {}),
    // Follow group order: merged runtime-kept chat tabs otherwise append to clients' visible strip.
    tabs: tabGroups
      ? orderMobileSessionTabsByGroups(normalizedTabs, tabGroups, tabGroupLayout)
      : normalizedTabs
  }
}
