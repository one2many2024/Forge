# `joinURL`: consistent `../` resolution and trailing-slash handling

`joinURL(...segments)` should behave predictably when segments contain `.` and `..` parts and
when the last segment ends with a slash. The current results for `../` are inconsistent (a
leading relative prefix can survive where it should have been consumed, or be consumed against a
root), and a trailing slash on the final argument is dropped by `withBase`, which builds on
`joinURL`.

Wanted behaviour:

- Empty or missing arguments (`undefined`, `""`) are ignored; no arguments gives `""`.
- All arguments are treated as one sequence of path parts separated by `/`; empty parts and `.`
  parts are skipped, and each `..` cancels the most recent remaining part.
- If, counted over the whole sequence, there are more `..` parts than ordinary parts, the result
  starts with one `../` per excess `..`. Otherwise the result keeps a leading `/` when the first
  argument started with `/`, or a leading `./` when it started with `./`.
- If the last argument ends with `/`, so does the result.

Examples: `("/a/b/c", "../../d")` gives `/a/d`; `("/a", "../../d")` gives `/d`;
`("/a", "../../../d")` gives `../d`; `("../a", "../b")` gives `b`; `("../a", "./../../b")` gives
`../b`; `("/", "./foo/")` gives `/foo/`.

For `withBase`, the base's trailing slash is now respected: `withBase("/", "/foo/")` gives `/foo/`
and `withBase("", "/foo")` gives `/foo`. Plain joins such as `("a", "b/", "/c")` giving `a/b/c`
keep working.
