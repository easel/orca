import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
import { Identifier, SessionId } from './structured-agent-session-identifiers'

export const StartUserBashParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      command: z.string().min(1).max(8192),
      cols: z.number().int().positive().max(500).optional(),
      rows: z.number().int().positive().max(500).optional()
    })
    .strict()
)

export const ExcludeUserBashParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      runId: Identifier('Invalid run id'),
      excluded: z.boolean()
    })
    .strict()
)
