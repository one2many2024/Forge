// bench edge case: an array with an empty element plus a non-empty one still compiles as before
import { describe, it, expect } from "vitest";
import { compile } from "./index.js";

describe("compile wildcard with a leading empty segment", () => {
  it("does not throw when at least one segment is non-empty", () => {
    const toPath = compile("/*foo");

    expect(toPath({ foo: ["", "a"] })).toBe("//a");
    expect(toPath({ foo: ["a", ""] })).toBe("/a/");
  });
});
