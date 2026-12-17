// bench edge case: parseSetCookie matches every attribute name case-insensitively
import { describe, it, expect } from "vitest";
import * as cookie from "./index.js";

describe("cookie.parseSetCookie attribute name casing", () => {
  it("recognises lower-case and upper-case attribute names", () => {
    expect(
      cookie.parseSetCookie(
        "id=a1; max-age=60; DOMAIN=example.com; pAtH=/app; httponly; SECURE; PARTITIONED; samesite=LAX; PRIORITY=High; expires=Wed, 21 Oct 2037 07:28:00 GMT",
      ),
    ).toEqual({
      name: "id",
      value: "a1",
      maxAge: 60,
      domain: "example.com",
      path: "/app",
      httpOnly: true,
      secure: true,
      partitioned: true,
      sameSite: "lax",
      priority: "high",
      expires: new Date("Wed, 21 Oct 2037 07:28:00 GMT"),
    });
  });
});
