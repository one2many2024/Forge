// bench edge case: the object form of stringifySetCookie produces the same header as the positional form
import { describe, it, expect } from "vitest";
import * as cookie from "./index.js";

describe("cookie.stringifySetCookie object form", () => {
  it("serializes attributes carried on the cookie object", () => {
    const attributes = {
      maxAge: 0,
      domain: "example.com",
      path: "/",
      expires: new Date(Date.UTC(2030, 0, 15, 12, 30, 45)),
      httpOnly: true,
      secure: true,
      partitioned: true,
      priority: "high" as const,
      sameSite: "lax" as const,
    };

    const fromObject = cookie.stringifySetCookie({
      name: "foo",
      value: "bar baz",
      ...attributes,
    });

    expect(fromObject).toBe(
      cookie.stringifySetCookie("foo", "bar baz", attributes),
    );
    expect(fromObject).toContain("Max-Age=0");
    expect(fromObject).toContain("HttpOnly");
  });
});
