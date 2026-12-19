export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export const unauthorized = () => json({ error: 'unauthorized' }, 401)
export const notFound = () => json({ error: 'not_found' }, 404)
export const badRequest = (details?: unknown) => json({ error: 'bad_request', details }, 400)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (s: string) => UUID_RE.test(s)

/** Parses a JSON request body; undefined when the body is missing or not JSON. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    return undefined
  }
}
