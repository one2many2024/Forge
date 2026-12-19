// bench edge case: the empty-wildcard error names the wildcard itself when it follows another parameter
import { describe, it, expect } from "vitest";
import { compile } from "./index.js";

describe("compile wildcard after a named parameter", () => {
  it("throws a TypeError naming the wildcard, not the preceding parameter", () => {
    const toPath = compile("/:id/*rest");

    expect(() => {
      toPath({ id: "abc", rest: [""] });
    }).toThrow(new TypeError('Expected "rest" to be a non-empty array'));
  });
});
