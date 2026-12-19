# `withBase` / `withoutBase` match a base that only shares a prefix with the path

Reported downstream: an app served under the base URL `/admin/` has a page at `/admin-dashboard`.
`withoutBase("/admin-dashboard", "/admin/")` returns `/-dashboard`, because the input merely starts
with the characters `/admin` and that is treated as the base being present. The page is then
routed to the wrong place.

`withBase` has the mirror problem: it decides the input "already has the base" by the same loose
prefix test, so `withBase("/admin-dashboard", "/admin/")` returns the input unchanged instead of
adding the base.

Wanted behaviour: a base (with or without its trailing slash) only counts as present when the
input either equals it or continues right after it with `/`, `?` or the end of the string, i.e.
the match ends on a path-segment boundary.

- `withoutBase("/admin-dashboard", "/admin/")` and with base `/admin`: unchanged, `/admin-dashboard`
- `withoutBase("/admin/admin-dashboard", "/admin/")` gives `/admin-dashboard`
- `withoutBase("/admin/dashboard", "/admin/")` gives `/dashboard`
- `withBase("/admin-dashboard", "/admin/")` and with base `/admin` give `/admin/admin-dashboard`
- `withBase("/admin/admin-dashboard", "/admin/")` and `withBase("/admin/dashboard", "/admin/")`
  are returned unchanged

All existing behaviour of both functions for genuine base matches, query strings, the root base
and absolute URLs must stay the same.
