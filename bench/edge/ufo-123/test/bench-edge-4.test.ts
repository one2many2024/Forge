// bench edge case: stringifyQuery serialises objects while undefined and null keep their old handling
import { describe, it, expect } from "vitest";
import { stringifyQuery } from "../src";

describe("stringifyQuery", () => {
  it("serialises an object value next to undefined and null values", () => {
    const obj = { x: [1, "two"] };
    expect(
      stringifyQuery({ a: "1", obj, u: undefined, n: null }),
    ).toBe(stringifyQuery({ a: "1", obj: JSON.stringify(obj), u: undefined, n: null }));
    expect(stringifyQuery({ a: "1", obj, u: undefined, n: null })).not.toContain(
      "u=",
    );
  });
});
