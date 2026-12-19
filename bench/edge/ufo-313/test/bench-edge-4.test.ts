// bench edge case: "?" right after the base is a boundary, so the base counts as present
import { describe, it, expect } from "vitest";
import { withBase } from "../src";

describe("withBase", () => {
  it("does not add the base again when it is followed directly by a query", () => {
    expect(withBase("/admin?tab=1", "/admin/")).toBe("/admin?tab=1");
  });
});
