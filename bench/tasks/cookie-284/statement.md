# Consistent error messages and defaults in `cookie`

The `cookie` package has grown its error messages over several API generations, and they no
longer follow one convention. `stringifyCookie` already says `cookie name is invalid: ...`, but
it reports a bad value as `cookie val is invalid: ...`, while `stringifySetCookie` still uses the
wording of the old `serialize(name, val, options)` signature: `argument name is invalid`,
`argument val is invalid`, `option domain is invalid`, and so on. Now that a set-cookie is
passed as one object, "argument" and "option" no longer describe anything.

Clean this up without changing which inputs are accepted or rejected:

- Every validation error thrown by `stringifyCookie` and `stringifySetCookie` is a `TypeError`
  whose message starts with `cookie <field> is invalid: ` followed by the offending value,
  where `<field>` is the property name: `name`, `value`, `maxAge`, `domain`, `path`, `expires`,
  `priority` or `sameSite`. In particular the value error reads `cookie value is invalid`
  (not `val`) in both functions.
- A custom `encode` or `decode` option replaces the built-in one only when it is actually
  provided; an option left `undefined` or `null` falls back to the default.
- Internal helper names should follow the same convention (the built-in decoder is the default
  decoder, like the existing default encoder).

Parsing results, serialised output and the public function signatures must not change.
