// bench edge case: a wildcard route counts as registered for every path it matches
import { Hono } from '../../hono'
import { methodNotAllowed } from '.'

describe('Method Not Allowed Middleware', () => {
  it('returns 405 for a path matched only by a wildcard route', async () => {
    const app = new Hono()
    app.use(methodNotAllowed({ app }))
    app.get('/files/*', (c) => c.text('file'))

    const res = await app.request('/files/a/b.txt', { method: 'POST' })

    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('GET, HEAD')
    expect(await res.text()).toBe('Method Not Allowed')
  })
})
