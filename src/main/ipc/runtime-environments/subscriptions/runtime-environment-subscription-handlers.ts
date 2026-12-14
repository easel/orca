import { BrowserWindow, ipcMain } from 'electron'
import { registerRuntimeEnvironmentSubscriptionControls } from './runtime-environment-binary-payload'
import {
  runtimeEnvironmentSubscriptionId,
  type RuntimeEnvironmentSubscribeArgs,
  type RuntimeEnvironmentSubscriptionHandlerDependencies
} from './runtime-environment-subscription-setup'
import { isHostWindowDocument } from '../teammate-view/teammate-view-channel'
import { openTeammateViewSubscription } from '../teammate-view/teammate-view-window-subscription'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { subscribeRuntimeEnvironmentForDocument } from './runtime-environment-document-subscription'
import { electronDocumentEndpoint } from '../../../backend-desktop/electron-document-endpoint'
import { windowOfSender } from '../../../window/app-window-registry'
import { assertFullTrustRemoteIpcCall } from '../../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'

export function registerRuntimeEnvironmentSubscriptionHandlers(
  args: RuntimeEnvironmentSubscriptionHandlerDependencies
): void {
  ipcMain.handle(
    'runtimeEnvironments:subscribe',
    (event, subscribe: RuntimeEnvironmentSubscribeArgs) => {
      const teammateView = isTeammateViewSelector(subscribe.selector)
      assertFullTrustRemoteIpcCall(event, subscribe, teammateView, {
        fromWebContents: (sender) => BrowserWindow?.fromWebContents?.(sender) ?? null,
        windowOfSender
      })
      return teammateView
        ? openTeammateViewSubscription(
            electronDocumentEndpoint(event),
            { ...subscribe, subscriptionId: runtimeEnvironmentSubscriptionId(subscribe) },
            isHostWindowDocument(event),
            args.remoteRuntimeSubscriptions
          )
        : subscribeRuntimeEnvironmentForDocument(args, electronDocumentEndpoint(event), subscribe)
    }
  )
  registerRuntimeEnvironmentSubscriptionControls(
    args.pendingSubscriptions,
    args.remoteRuntimeSubscriptions
  )
}
