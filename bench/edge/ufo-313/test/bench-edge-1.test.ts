// bench edge case: a non-separator character (dot) right after the base is not a boundary
import { describe, it, expect } from "vitest";
import { withoutBase } from "../src";

describe("withoutBase", () => {
  it("does not strip a base that is only a prefix of a file name", () => {
    expect(withoutBase("/admin.html", "/admin")).toBe("/admin.html");
  });
});
