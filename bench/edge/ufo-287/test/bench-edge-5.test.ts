// bench edge case: encoded values (spaces, unicode, ampersand) survive filtering intact
import { describe, it, expect } from "vitest";
import { filterQuery, getQuery } from "../src";

describe("filterQuery", () => {
  it("keeps encoded values decodable to the same text", () => {
    const out = filterQuery(
      "/foo?q=hello%20world&bar=1&u=%E5%A5%BD&amp=a%26b",
      (key) => key !== "bar",
    );
    expect(out.startsWith("/foo?")).toBe(true);
    expect(getQuery(out)).toMatchObject({ q: "hello world", u: "好", amp: "a&b" });
    expect(Object.keys(getQuery(out))).toEqual(["q", "u", "amp"]);
  });
});
