// bench edge case: a repeated key that is kept keeps all of its values
import { describe, it, expect } from "vitest";
import { filterQuery } from "../src";

describe("filterQuery", () => {
  it("keeps every occurrence of a repeated key", () => {
    expect(filterQuery("/foo?a=1&bar=x&a=2", (key) => key !== "bar")).toBe(
      "/foo?a=1&a=2",
    );
  });
});
