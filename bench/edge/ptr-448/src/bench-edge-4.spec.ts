// bench edge case: a non-string element still reports the element error, even next to an empty string
import { describe, it, expect } from "vitest";
import { compile } from "./index.js";

describe("compile wildcard with an empty and a non-string element", () => {
  it("keeps the existing per-element type error", () => {
    const toPath = compile("/*foo");

    expect(() => {
      toPath({ foo: ["", 1] as any });
    }).toThrow(new TypeError('Expected "foo/1" to be a string'));
  });
});
