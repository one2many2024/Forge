# Cookie parser accepts a lone double quote as an empty value

Hono's cookie parsing utility (`parse()` from `hono/utils/cookie`, also used by the cookie helper's `getCookie()`) treats a cookie value wrapped in double quotes as a quoted string and returns what is between the quotes. That is correct for `foo="bar"` (gives `bar`) and for `foo=""` (gives an empty string).

The problem is a value that is a single double-quote character, as in the header `Cookie: foo="`. It both starts and ends with a quote, so today it is unwrapped into an empty string and the malformed cookie is accepted as `{ foo: '' }`.

Expected behaviour:

- `parse('foo="')` returns `{}`: a standalone `"` is not a valid cookie value and the cookie is dropped, just like the other malformed values `foo=bar"` and `foo="bar` already are.
- `parse('foo=""')` still returns `{ foo: '' }`.
- `parse('foo="bar"')` still returns `{ foo: 'bar' }`.
- Parsing of all other cookies in the same header is unaffected.

Only quoted values with an opening and a separate closing quote should be unwrapped.
