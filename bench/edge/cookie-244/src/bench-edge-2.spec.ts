// bench edge case: Max-Age=0 is kept while empty, fractional and exponent max-ages are dropped
import { describe, it, expect } from "vitest";
import * as cookie from "./index.js";

describe("cookie.parseSetCookie max-age boundaries", () => {
  it("keeps zero and drops values that are not plain integers", () => {
    expect(cookie.parseSetCookie("k=v; Max-Age=0")).toEqual({
      name: "k",
      value: "v",
      maxAge: 0,
    });
    expect(cookie.parseSetCookie("k=v; Max-Age=1.5")).toEqual({
      name: "k",
      value: "v",
    });
    expect(cookie.parseSetCookie("k=v; Max-Age=1e3")).toEqual({
      name: "k",
      value: "v",
    });
    expect(cookie.parseSetCookie("k=v; Max-Age=")).toEqual({
      name: "k",
      value: "v",
    });
  });
});
