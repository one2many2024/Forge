// bench edge case: removing every parameter keeps the fragment and drops the "?"
import { describe, it, expect } from "vitest";
import { filterQuery } from "../src";

describe("filterQuery", () => {
  it("keeps the hash when all parameters are removed", () => {
    expect(filterQuery("/foo?bar=1#section", (key) => key !== "bar")).toBe(
      "/foo#section",
    );
  });
});
