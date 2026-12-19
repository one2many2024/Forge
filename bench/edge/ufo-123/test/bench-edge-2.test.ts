// bench edge case: an array mixing objects and plain values keeps repeated keys, serialising only the objects
import { describe, it, expect } from "vitest";
import { getQuery, withQuery } from "../src";

describe("withQuery", () => {
  it("writes one repeated key per array item", () => {
    const out = withQuery("/", { p: [{ id: 1 }, "x", 2] });
    expect(getQuery(out).p).toEqual(['{"id":1}', "x", "2"]);
    expect(out).not.toContain("object");
  });
});
