import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const text = lazyZodSchema(() => z.string().optional())
const count = lazyZodSchema(() => z.number().optional())

export const storedUserBashRecord = lazyZodSchema(() =>
  z.object({
    runId: z.string(),
    ptyId: z.string(),
    command: z.string(),
    cwd: z.string(),
    state: z.enum(['running', 'completed']),
    exitCode: z.number().nullable(),
    startedAt: z.number(),
    completedAt: count,
    output: z
      .object({
        head: z.string(),
        byteLength: z.number(),
        digest: z.string(),
        truncated: z.boolean()
      })
      .optional(),
    spillPath: text,
    usedAlternateScreen: z.literal(true).optional(),
    excluded: z.literal(true).optional(),
    readWith: text
  })
)

export const storedUserBashBlockFields = () => ({
  userBash: storedUserBashRecord.optional(),
  userBashCleared: z.literal(true).optional()
})
