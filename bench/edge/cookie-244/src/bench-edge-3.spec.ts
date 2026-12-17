// bench edge case: an "=" inside an attribute does not turn a name-less cookie into a name
import { describe, it, expect } from "vitest";
import * as cookie from "./index.js";

describe("cookie.parseSetCookie name-less cookie with attributes", () => {
  it("treats the text before the first ';' as the value when it has no '='", () => {
    expect(cookie.parseSetCookie("abc; Path=/x; Secure")).toEqual({
      name: "",
      value: "abc",
      path: "/x",
      secure: true,
    });
  });
});
