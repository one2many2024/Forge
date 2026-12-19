# `withoutBase` can produce a protocol-relative URL (open redirect)

`withoutBase(input, base)` strips a base path from the front of a URL. When the part left after
the base begins with more than one slash, the result currently keeps those slashes. For example,
removing the base `/legacy` from `/legacy//evil.com` gives `//evil.com`.

Browsers read a string that starts with `//` as a protocol-relative URL pointing at another host.
Applications that pass the output of `withoutBase` into a redirect `Location` header (route rules
in server frameworks do exactly this) can therefore be steered to an attacker's domain: an open
redirect.

Wanted behaviour: whatever remains after the base is removed is always a path on the same host.
Any run of leading slashes in the remainder collapses to a single `/`. This must hold whether or
not the base itself ends with a slash, and for any number of extra slashes:

- base `/legacy` or `/legacy/`, input `/legacy//evil.com` gives `/evil.com`
- base `/legacy`, input `/legacy///evil.com` gives `/evil.com`
- base `/legacy`, input `/legacy//` gives `/`

Everything `withoutBase` does correctly today (inputs that do not start with the base, inputs with
a query string, absolute URLs with a protocol, the root base `/`) must keep working as before.
