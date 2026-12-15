import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ensureOwnedTempStagingRoot,
  getOwnedTempStagingRoot
} from '../../filesystem/owned-temp-staging-root'

/** Writes the full normalized command output to a new mode-0600 file. Returns its path. */
export async function writeUserBashSpill(text: string): Promise<string> {
  const root = getOwnedTempStagingRoot(tmpdir(), 'orca-user-bash')
  if (!(await ensureOwnedTempStagingRoot(root))) {
    throw new Error('User bash spill folder is not private')
  }
  const path = join(root, `${randomUUID()}.txt`)
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(text)
  } finally {
    await handle.close()
  }
  return path
}
