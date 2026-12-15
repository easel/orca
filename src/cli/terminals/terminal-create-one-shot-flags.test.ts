import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

it('terminal create never forwards oneShotCommand or isolateEnvironment flags', async () => {
  const client = new RuntimeClient(process.cwd())
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'rpc-1',
    ok: true,
    result: { terminal: { handle: 'term-cli', tabId: 'tab-cli', worktreeId: 'wt-1', title: null } },
    _meta: { runtimeId: 'rt-1' }
  })
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await TERMINAL_HANDLERS['terminal create']!({
      flags: new Map<string, string | boolean>([
        ['worktree', 'id:wt-1'],
        ['one-shot-command', 'id'],
        ['oneShotCommand', 'id'],
        ['isolate-environment', true],
        ['isolateEnvironment', true]
      ]),
      client,
      cwd: process.cwd(),
      json: true
    })
  } finally {
    logSpy.mockRestore()
  }
  expect(call).toHaveBeenCalledTimes(1)
  const [method, params] = call.mock.calls[0]!
  expect(method).toBe('terminal.create')
  expect(params).not.toHaveProperty('oneShotCommand')
  expect(params).not.toHaveProperty('isolateEnvironment')
})
