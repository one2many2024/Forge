// bench edge case: stringifySetCookie output parses back to the same cookie with parseSetCookie
import { describe, it, expect } from "vitest";
import * as cookie from "./index.js";

describe("cookie Set-Cookie round trip", () => {
  it("round-trips a cookie with every attribute and an encoded value", () => {
    const original = {
      name: "sid",
      value: "a b;c",
      maxAge: -1,
      domain: "example.com",
      path: "/",
      expires: new Date(Date.UTC(2030, 0, 15, 12, 30, 45)),
      httpOnly: true,
      secure: true,
      partitioned: true,
      priority: "medium" as const,
      sameSite: "none" as const,
    };

    expect(cookie.parseSetCookie(cookie.stringifySetCookie(original))).toEqual(
      original,
    );
  });
});
