# `__proto__` in request data must not change an object's prototype

Several of Hono's parsers build a plain object keyed by names that come straight from the request. When one of those names is `__proto__`, assigning it on an ordinary object literal changes that object's prototype instead of storing a key, so the returned object behaves oddly (the value is missing from its own keys and inherited members appear). This is a correctness problem limited to the returned object; it is not about polluting `Object.prototype` globally.

Make these results objects without a prototype, so that `__proto__` is stored and read back like any other key:

- `c.req.header()` (all headers as an object): the returned object has a `null` prototype, even when a header is named `__proto__`.
- The query-string parser used by `c.req.query()` / `c.req.queries()` (`getQueryParams()` in `hono/utils/url`): for `?__proto__=a&__proto__=b` in multi-value mode the result has a `null` prototype and `result['__proto__']` is `['a', 'b']`.
- The `Accept`-style header parser (`parseAccept()` in `hono/utils/accept`): for `text/html;__proto__=x` the `params` object of the entry has a `null` prototype and `params['__proto__']` is `'x'`.

All existing results for ordinary keys must stay the same.
