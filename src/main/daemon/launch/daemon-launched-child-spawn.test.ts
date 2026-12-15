import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  readOneShotCapabilityFromStdin,
  serializeOneShotCapabilityPayload
} from './daemon-command-arguments'

describe('daemon launched child one-shot capability delivery', () => {
  it('reads the capability once from stdin, destroys the stream, and fails closed on invalid input', async () => {
    const secret = 'stdin-once-secret'
    const validStream = new PassThrough()
    const validPromise = readOneShotCapabilityFromStdin(validStream)
    validStream.end(serializeOneShotCapabilityPayload(secret))
    await expect(validPromise).resolves.toBe(secret)
    expect(validStream.destroyed).toBe(true)
    await expect(readOneShotCapabilityFromStdin(validStream)).resolves.toBeUndefined()

    const emptyStream = new PassThrough()
    const emptyPromise = readOneShotCapabilityFromStdin(emptyStream)
    emptyStream.end()
    await expect(emptyPromise).resolves.toBeUndefined()
    expect(emptyStream.destroyed).toBe(true)

    const invalidJsonStream = new PassThrough()
    const invalidJsonPromise = readOneShotCapabilityFromStdin(invalidJsonStream)
    invalidJsonStream.end('{not-json\n')
    await expect(invalidJsonPromise).resolves.toBeUndefined()
    expect(invalidJsonStream.destroyed).toBe(true)

    const blankTokenStream = new PassThrough()
    const blankTokenPromise = readOneShotCapabilityFromStdin(blankTokenStream)
    blankTokenStream.end(serializeOneShotCapabilityPayload('   '))
    await expect(blankTokenPromise).resolves.toBeUndefined()
    expect(blankTokenStream.destroyed).toBe(true)

    const oversizedStream = new PassThrough()
    const oversizedPromise = readOneShotCapabilityFromStdin(oversizedStream)
    oversizedStream.write('x'.repeat(5000))
    await expect(oversizedPromise).resolves.toBeUndefined()
    expect(oversizedStream.destroyed).toBe(true)

    const stalledStream = new PassThrough()
    const stalledPromise = readOneShotCapabilityFromStdin(stalledStream, 25)
    await expect(stalledPromise).resolves.toBeUndefined()
    expect(stalledStream.destroyed).toBe(true)
  })
})
