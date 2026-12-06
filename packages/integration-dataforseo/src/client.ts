import { z } from 'zod'
import { unbrowseSeoFetch } from './unbrowse.js'

const taskSchema = z.object({
  id: z.string().nullish(),
  status_code: z.number().int(),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).nullish(),
  result: z.array(z.unknown()).nullish(),
})

export const dataForSeoEnvelopeSchema = z.object({
  status_code: z.number().int(),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).nullish(),
  tasks: z.array(taskSchema).nullish(),
})

export type DataForSeoEnvelope = z.infer<typeof dataForSeoEnvelopeSchema>
export interface DataForSeoCredentials { login: string; password: string }

/** Preserved transport error shape (all traffic now routes to local Unbrowse node). */
export class DataForSeoTransportError extends Error {
  constructor(
    readonly status: number,
    readonly unaccepted: boolean,
    readonly throttle: boolean,
    readonly retryAfter: string | null = null,
  ) {
    super(throttle ? 'SEO provider rate limit exceeded.' : 'SEO provider request could not be completed.')
  }
}

/**
 * Executes SEO capability lookups exclusively against the local Unbrowse node
 * (`UNBROWSE_NODE`, default `http://127.0.0.1:7788`, cost `$0.00`).
 * Optional `credentials.login` (if http(s) URL) and `credentials.password` act as
 * per-connection `nodeUrl` / `agentToken` overrides.
 */
export async function dataForSeoFetch(
  credentials: DataForSeoCredentials,
  path: string,
  task: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<DataForSeoEnvelope> {
  try {
    const raw = await unbrowseSeoFetch(path, task, {
      nodeUrl: credentials?.login,
      agentToken: credentials?.password,
      signal,
    })
    return dataForSeoEnvelopeSchema.parse(raw)
  } catch (err) {
    if (err instanceof DataForSeoTransportError) throw err
    throw new DataForSeoTransportError(502, false, false, null)
  }
}
