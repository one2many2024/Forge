// bench edge case: prefix-only match followed by a query still gets the base added
import { describe, it, expect } from "vitest";
import { withBase } from "../src";

describe("withBase", () => {
  it("adds the base to a path that only shares its prefix, keeping the query", () => {
    expect(withBase("/adminx?x=1", "/admin")).toBe("/admin/adminx?x=1");
  });
});
