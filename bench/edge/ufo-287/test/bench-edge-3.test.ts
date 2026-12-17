// bench edge case: predicate decides on the value (second argument), not only the key
import { describe, it, expect } from "vitest";
import { filterQuery } from "../src";

describe("filterQuery", () => {
  it("filters by parameter value and keeps order of the kept ones", () => {
    expect(
      filterQuery("/foo?a=keep&b=drop&c=keep", (_key, value) => value === "keep"),
    ).toBe("/foo?a=keep&c=keep");
  });
});
