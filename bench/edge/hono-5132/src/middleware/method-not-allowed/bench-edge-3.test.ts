// bench edge case: routes of a sub-app mounted under a parameterised prefix are found
import { Hono } from '../../hono'
import { methodNotAllowed } from '.'

describe('Method Not Allowed Middleware', () => {
  it('works with a sub-app mounted on a parameterised path', async () => {
    const api = new Hono()
    api.get('/repos', (c) => c.text('repos'))
    api.post('/repos', (c) => c.text('created'))

    const app = new Hono()
    app.use(methodNotAllowed({ app }))
    app.route('/orgs/:org', api)

    const res = await app.request('/orgs/acme/repos', { method: 'DELETE' })

    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('GET, HEAD, POST')
  })
})
