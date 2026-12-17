// bench edge case: a wildcard inside an optional group still rejects a value that joins to an empty string
import { describe, it, expect } from "vitest";
import { compile } from "./index.js";

describe("compile wildcard in optional group", () => {
  it("throws instead of emitting an empty optional segment", () => {
    const toPath = compile("/files{/*path}");

    expect(() => {
      toPath({ path: [""] });
    }).toThrow(new TypeError('Expected "path" to be a non-empty array'));
  });
});
