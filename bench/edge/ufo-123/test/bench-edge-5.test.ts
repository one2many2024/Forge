// bench edge case: nested null and non-ASCII text inside an object value round-trip through the URL
import { describe, it, expect } from "vitest";
import { getQuery, withQuery } from "../src";

describe("withQuery", () => {
  it("keeps nested null and unicode in the serialised object, alongside existing params", () => {
    const out = withQuery("/path?keep=1", { p: { name: "好", v: null } });
    expect(getQuery(out)).toMatchObject({
      keep: "1",
      p: '{"name":"好","v":null}',
    });
  });
});
