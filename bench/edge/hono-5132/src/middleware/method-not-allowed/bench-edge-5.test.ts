// bench edge case: the custom handler is not called when the path has no routes or the method is allowed
import type { Context } from '../../context'
import { Hono } from '../../hono'
import { methodNotAllowed } from '.'

describe('Method Not Allowed Middleware', () => {
  it('only calls onMethodNotAllowed when a 405 applies', async () => {
    const onMethodNotAllowed = vi.fn((c: Context, allowedMethods: string[]) =>
      c.text('custom', 405, { Allow: allowedMethods.join(', ') })
    )
    const app = new Hono()
    app.use(methodNotAllowed({ app, onMethodNotAllowed }))
    app.get('/resource', (c) => c.text('GET'))

    const missing = await app.request('/missing', { method: 'POST' })
    expect(missing.status).toBe(404)

    const allowed = await app.request('/resource')
    expect(allowed.status).toBe(200)

    expect(onMethodNotAllowed).not.toHaveBeenCalled()

    const notAllowed = await app.request('/resource', { method: 'POST' })
    expect(notAllowed.status).toBe(405)
    expect(await notAllowed.text()).toBe('custom')
    expect(onMethodNotAllowed).toHaveBeenCalledTimes(1)
    expect(onMethodNotAllowed.mock.calls[0][1]).toEqual(['GET', 'HEAD'])
  })
})
