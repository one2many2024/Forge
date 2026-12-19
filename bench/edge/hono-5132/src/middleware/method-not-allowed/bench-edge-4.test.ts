// bench edge case: plain middleware registered with app.use() on a path does not make it a 405 candidate
import { Hono } from '../../hono'
import { methodNotAllowed } from '.'

describe('Method Not Allowed Middleware', () => {
  it('keeps 404 for a path that only has middleware', async () => {
    const app = new Hono()
    app.use(methodNotAllowed({ app }))
    app.use('/only-middleware', async (_c, next) => {
      await next()
    })
    app.get('/other', (c) => c.text('other'))

    const res = await app.request('/only-middleware', { method: 'POST' })

    expect(res.status).toBe(404)
    expect(res.headers.has('Allow')).toBe(false)
  })
})
