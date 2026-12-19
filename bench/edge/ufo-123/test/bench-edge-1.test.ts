// bench edge case: JSON text with reserved characters (space, &, #, +, =) is encoded like a string
import { describe, it, expect } from "vitest";
import { getQuery, withQuery } from "../src";

describe("withQuery", () => {
  it("encodes an object value exactly like its JSON string", () => {
    const value = { s: "a b&c#d+e=f" };
    const out = withQuery("/", { p: value });
    expect(out).toBe(withQuery("/", { p: JSON.stringify(value) }));
    expect(getQuery(out).p).toBe(JSON.stringify(value));
  });
});
