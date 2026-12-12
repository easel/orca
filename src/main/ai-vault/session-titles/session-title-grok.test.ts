import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => home.dir }
})

const { readAiVaultSessionTitlesFromFiles } = await import('./session-title-file-reader')

const TERMINAL_ID = '11111111-1111-4111-8111-111111111111'
const DESKTOP_ID = '22222222-2222-4222-8222-222222222222'
const LEGACY_ID = '33333333-3333-4333-8333-333333333333'
const MISMATCHED_ID = '44444444-4444-4444-8444-444444444444'

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home.dir, { recursive: true, force: true })
})

async function writeStoreFile(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(content))
}

it('names Grok sessions by id alone from every store Grok writes, and follows a rename', async () => {
  home.dir = await mkdtemp(join(tmpdir(), 'orca-grok-title-'))
  const grokHome = join(home.dir, 'custom-grok')
  vi.stubEnv('GROK_HOME', grokHome)
  const terminalMeta = join(grokHome, 'agent-host', 'sessions', TERMINAL_ID, 'meta.json')
  const legacyDir = join(grokHome, 'sessions', 'encoded-cwd', LEGACY_ID)
  await writeStoreFile(terminalMeta, { sessionId: TERMINAL_ID, title: 'Terminal name' })
  await writeStoreFile(
    join(home.dir, '.grok', 'agent-host-daemon', 'sessions', DESKTOP_ID, 'meta.json'),
    { sessionId: DESKTOP_ID, title: 'Desktop name' }
  )
  await writeStoreFile(join(legacyDir, 'summary.json'), {
    info: { id: LEGACY_ID },
    generated_title: 'Legacy name'
  })
  await writeStoreFile(join(legacyDir, 'chat_history.jsonl'), {})
  await writeStoreFile(join(grokHome, 'agent-host', 'sessions', MISMATCHED_ID, 'meta.json'), {
    sessionId: TERMINAL_ID,
    title: 'Not this session'
  })
  const requests = [TERMINAL_ID, DESKTOP_ID, LEGACY_ID, MISMATCHED_ID, '../escape'].map(
    (sessionId) => ({ agent: 'grok' as const, sessionId })
  )

  expect((await readAiVaultSessionTitlesFromFiles(requests)).titles).toEqual([
    { agent: 'grok', sessionId: TERMINAL_ID, title: 'Terminal name', kind: 'named' },
    { agent: 'grok', sessionId: DESKTOP_ID, title: 'Desktop name', kind: 'named' },
    { agent: 'grok', sessionId: LEGACY_ID, title: 'Legacy name', kind: 'named' }
  ])

  await writeStoreFile(terminalMeta, { sessionId: TERMINAL_ID, title: 'Renamed' })
  expect((await readAiVaultSessionTitlesFromFiles(requests.slice(0, 1))).titles[0]?.title).toBe(
    'Renamed'
  )
})

it('skips an unreadable store and never borrows another session name', async () => {
  home.dir = await mkdtemp(join(tmpdir(), 'orca-grok-title-'))
  vi.stubEnv('GROK_HOME', '')
  const grokHome = join(home.dir, '.grok')
  const hostMeta = (host: string, id: string) => join(grokHome, host, 'sessions', id, 'meta.json')
  const writeLegacy = async (folderId: string, summaryId: string) => {
    const dir = join(grokHome, 'sessions', 'encoded-cwd', folderId)
    await writeStoreFile(join(dir, 'summary.json'), {
      info: { id: summaryId },
      generated_title: 'Legacy name'
    })
    await writeStoreFile(join(dir, 'chat_history.jsonl'), {})
  }
  const [malformedId, oversizedId, foreignId] = [
    '55555555-5555-4555-8555-555555555555',
    '66666666-6666-4666-8666-666666666666',
    '77777777-7777-4777-8777-777777777777'
  ]
  await mkdir(dirname(hostMeta('agent-host', malformedId)), { recursive: true })
  await writeFile(hostMeta('agent-host', malformedId), '{"title":')
  await writeLegacy(malformedId, malformedId)
  await writeStoreFile(hostMeta('agent-host', oversizedId), {
    sessionId: oversizedId,
    title: 'Oversized',
    padding: 'x'.repeat(1024 * 1024)
  })
  await writeStoreFile(hostMeta('agent-host-daemon', oversizedId), {
    sessionId: oversizedId,
    title: 'Desktop name'
  })
  await writeLegacy(foreignId, malformedId)

  const { titles } = await readAiVaultSessionTitlesFromFiles(
    [malformedId, oversizedId, foreignId].map((sessionId) => ({ agent: 'grok', sessionId }))
  )
  expect(titles).toEqual([
    { agent: 'grok', sessionId: malformedId, title: 'Legacy name', kind: 'named' },
    { agent: 'grok', sessionId: oversizedId, title: 'Desktop name', kind: 'named' }
  ])
})
