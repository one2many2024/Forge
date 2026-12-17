// bench edge case: an empty object value is serialised as "{}", not dropped or "[object Object]"
import { describe, it, expect } from "vitest";
import { getQuery, withQuery } from "../src";

describe("withQuery", () => {
  it("serialises an empty object as {}", () => {
    const out = withQuery("/", { p: {} });
    expect(out).toBe(withQuery("/", { p: "{}" }));
    expect(getQuery(out).p).toBe("{}");
  });
});
