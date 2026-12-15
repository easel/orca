// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { useNativeChatComposerError } from '../controls/use-native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatComposerSubmit } from './use-native-chat-composer-submit'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('leaves goal mode with the draft kept when goals are off, so the next send is a message', async () => {
  const draftScopeKey = 'goals-disabled'
  const draft = 'ship the release'
  updateNativeChatComposerDraft(draftScopeKey, { text: draft }, 'immediate')
  const setObjective = vi.fn(async () => 'goalsDisabled' as const)
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a goal-mode send reads only these transport members.
  const structuredTransport = {
    threadGoal: { setObjective },
    onSubmitted: () => {},
    capturePresentation: () => () => true,
    optionSnapshot: []
  } as unknown as NativeChatStructuredComposerTransport
  const { result, rerender } = renderHook(
    (props: { draft: string }) =>
      useNativeChatComposerSubmit({
        structuredTransport,
        agent: 'codex',
        draftScopeKey,
        draft: props.draft,
        caret: props.draft.length,
        textareaRef: { current: null },
        imageAttachments: [],
        disabled: false,
        sendPty: () => {},
        sendStructured,
        setDraft,
        setCaret: () => {}
      }),
    { initialProps: { draft: '/goal' } }
  )
  act(() => result.current.send())
  expect(result.current.goalMode.active).toBe(true)
  rerender({ draft })
  setDraft.mockClear()
  await act(async () => result.current.send())
  expect(setObjective).toHaveBeenCalledWith(draft)
  expect(result.current.goalMode.active).toBe(false)
  expect(setDraft).not.toHaveBeenCalledWith('')
  act(() => result.current.send())
  expect(setObjective).toHaveBeenCalledTimes(1)
  expect(sendStructured).toHaveBeenCalledWith(draft, [])
})

it('reports the mention hold reason on Enter, clears it when the hold ends, and preserves unrelated errors', () => {
  const draftScopeKey = 'mention-hold-enter'
  const draft = '@bot hello'
  updateNativeChatComposerDraft(draftScopeKey, { text: draft }, 'immediate')
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  const causes = {
    working: false,
    stopping: false,
    prompt: false,
    sending: false,
    rewinding: false,
    command: false,
    queued: false,
    background: false,
    retry: false
  }
  const { result, rerender } = renderHook(
    (props: { held: boolean }) => {
      const error = useNativeChatComposerError(causes, 'session-1')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: held submit reads only onError.
      const structuredTransport = {
        onError: error.reportComposerError
      } as unknown as NativeChatStructuredComposerTransport
      const submit = useNativeChatComposerSubmit({
        structuredTransport,
        agent: 'codex',
        draftScopeKey,
        draft,
        caret: draft.length,
        textareaRef: { current: null },
        imageAttachments: [],
        disabled: false,
        held: props.held,
        heldReason: props.held ? "Checking the bot's chat…" : undefined,
        sendPty: () => {},
        sendStructured,
        setDraft,
        setCaret: () => {}
      })
      return { ...error, ...submit }
    },
    { initialProps: { held: true } }
  )
  act(() => result.current.send())
  expect(result.current.composerError?.text).toBe("Checking the bot's chat…")
  expect(sendStructured).not.toHaveBeenCalled()
  expect(setDraft).not.toHaveBeenCalled()

  // Ending the mention hold clears the mention-hold error automatically.
  rerender({ held: false })
  expect(result.current.composerError).toBeNull()

  // An unrelated error reported before the hold ends is preserved when the hold releases.
  rerender({ held: true })
  act(() => result.current.send())
  expect(result.current.composerError?.text).toBe("Checking the bot's chat…")
  act(() => result.current.reportComposerError('Unrelated send failure'))
  rerender({ held: false })
  expect(result.current.composerError?.text).toBe('Unrelated send failure')
})

it('runs bash on explicit submit before agent delivery, clears the draft, and blocks images', async () => {
  const draftScopeKey = 'bash-submit'
  const runUserBash = vi.fn(async () => {})
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  const onSubmitted = vi.fn()
  const onError = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bash submit reads only these transport members.
  const structuredTransport = {
    runUserBash,
    onSubmitted,
    onError
  } as unknown as NativeChatStructuredComposerTransport
  const draft = '! ls -la'
  const { result } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey,
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: true,
      sendPty: () => {},
      sendStructured,
      setDraft,
      setCaret: () => {}
    })
  )
  expect(result.current.messageDelivery).toBe(false)
  expect(runUserBash).not.toHaveBeenCalled()

  act(() => result.current.send())
  expect(runUserBash).not.toHaveBeenCalled()
  expect(sendStructured).not.toHaveBeenCalled()
  expect(setDraft).not.toHaveBeenCalled()

  const { result: enabled } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey: 'bash-submit-enabled',
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: false,
      sendPty: () => {},
      sendStructured,
      setDraft,
      setCaret: () => {}
    })
  )
  await act(async () => enabled.current.send())
  expect(runUserBash).toHaveBeenCalledWith('ls -la')
  expect(sendStructured).not.toHaveBeenCalled()
  expect(onSubmitted).toHaveBeenCalled()
  expect(setDraft).toHaveBeenCalledWith('')
  expect(onError).toHaveBeenCalledWith(null)

  onError.mockClear()
  const { result: withImages } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey: 'bash-images',
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [{ id: 'img-1', path: '/tmp/x.png' }],
      disabled: false,
      sendPty: () => {},
      sendStructured,
      setDraft,
      setCaret: () => {}
    })
  )
  act(() => withImages.current.send())
  expect(runUserBash).toHaveBeenCalledTimes(1)
  expect(onError).toHaveBeenCalledWith('Remove attachments before running a shell command.')
})

it('keeps the draft when bash start fails', async () => {
  const draftScopeKey = 'bash-start-failure'
  const draft = '! npm test'
  const runUserBash = vi.fn(async () => {
    throw new Error('start failed')
  })
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  const onError = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bash submit reads only these transport members.
  const structuredTransport = {
    runUserBash,
    onError,
    onSubmitted: () => {}
  } as unknown as NativeChatStructuredComposerTransport
  const { result } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey,
      draft,
      caret: draft.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: false,
      sendPty: () => {},
      sendStructured,
      setDraft,
      setCaret: () => {}
    })
  )
  await act(async () => result.current.send())
  expect(runUserBash).toHaveBeenCalledWith('npm test')
  expect(setDraft).not.toHaveBeenCalledWith('')
  expect(sendStructured).not.toHaveBeenCalled()
})

it('leaves toggle bash to explicit Enter and does not auto-run on mount', () => {
  const draftScopeKey = 'bash-toggle'
  const runUserBash = vi.fn(async () => {})
  const sendStructured = vi.fn(async () => true)
  const setDraft = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bash toggle reads runUserBash only.
  const structuredTransport = {
    runUserBash,
    onError: () => {}
  } as unknown as NativeChatStructuredComposerTransport
  const { result } = renderHook(() =>
    useNativeChatComposerSubmit({
      structuredTransport,
      agent: 'codex',
      draftScopeKey,
      draft: 'pnpm test',
      caret: 'pnpm test'.length,
      textareaRef: { current: null },
      imageAttachments: [],
      disabled: false,
      sendPty: () => {},
      sendStructured,
      setDraft,
      setCaret: () => {}
    })
  )
  act(() => result.current.bashMode.toggle())
  expect(result.current.bashMode.active).toBe(true)
  expect(runUserBash).not.toHaveBeenCalled()

  act(() => result.current.send())
  expect(runUserBash).toHaveBeenCalledWith('pnpm test')
  expect(sendStructured).not.toHaveBeenCalled()
})
