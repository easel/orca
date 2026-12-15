import { describe, expect, it } from 'vitest'
import { HumanOnlyRpcForbiddenError } from '../../runtime/rpc/methods/structured-sessions/user-bash/user-bash-gate'
import { DESKTOP_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  assertHumanDesktopUserBashTerminalAccess,
  isUserBashCapturePty,
  registerUserBashCapturePty,
  unregisterUserBashCapturePty
} from './user-bash-pty-access'

describe('user-bash capture pty access', () => {
  it('tracks capture PTYs and refuses non-desktop terminal access', () => {
    registerUserBashCapturePty('pty-capture')
    expect(isUserBashCapturePty('pty-capture')).toBe(true)

    const runtime = {
      resolveLiveLeafForHandle: () => ({ ptyId: 'pty-capture' })
    }

    expect(() =>
      assertHumanDesktopUserBashTerminalAccess(
        {
          caller: { kind: 'paired-device', deviceId: 'phone-1' },
          clientKind: 'runtime',
          clientId: 'mobile',
          connectionId: 'mobile:1:1'
        },
        runtime as never,
        'handle-capture'
      )
    ).toThrow(HumanOnlyRpcForbiddenError)

    expect(() =>
      assertHumanDesktopUserBashTerminalAccess(
        {
          caller: DESKTOP_RPC_CALLER,
          clientKind: 'runtime',
          clientId: 'desktop-renderer',
          connectionId: 'desktop-renderer:42:1'
        },
        runtime as never,
        'handle-capture'
      )
    ).not.toThrow()

    unregisterUserBashCapturePty('pty-capture')
    expect(isUserBashCapturePty('pty-capture')).toBe(false)
  })
})
