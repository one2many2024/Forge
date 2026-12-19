// bench edge case: Allow follows registration order when GET is not first, with HEAD right after GET
import { Hono } from '../../hono'
import { methodNotAllowed } from '.'

describe('Method Not Allowed Middleware', () => {
  it('lists methods in registration order with HEAD directly after GET', async () => {
    const app = new Hono()
    app.use(methodNotAllowed({ app }))
    app.post('/resource', (c) => c.text('POST'))
    app.get('/resource', (c) => c.text('GET'))
    app.put('/resource', (c) => c.text('PUT'))

    const res = await app.request('/resource', { method: 'DELETE' })

    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('POST, GET, HEAD, PUT')
  })
})
