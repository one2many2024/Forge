# `stringifySetCookie` emits an invalid `Max-Age` for huge integers

`stringifySetCookie` validates the `maxAge` attribute so that the header it produces is always
well formed: it already throws for non-numbers, `Infinity`, `NaN` and non-integers. But very
large integers get through. JavaScript renders numbers of `1e21` and above in exponential
notation, so

    stringifySetCookie({ name: "foo", value: "bar", maxAge: 1e21 })

returns `"foo=bar; Max-Age=1e+21"`. RFC 6265 only allows digits (optionally with a leading
minus) in a Max-Age value, so no compliant client accepts that header. The same thing breaks a
round trip: a server may legitimately send `Max-Age=` followed by 22 digits, `parseSetCookie`
reads it as `1e21`, and writing it back out produces the broken header.

Expected behaviour: a `maxAge` that cannot be written as a plain, exact integer is rejected the
same way as the other invalid values, with a `TypeError` whose message starts with
`cookie maxAge is invalid`. Every realistic Max-Age must still be accepted and written as
before, including `0`, negative values such as `-1`, and ordinary values like `1000` or one
year in seconds. Leaving `maxAge` undefined still omits the attribute.
