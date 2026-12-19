// bench edge case: absolute URL with auth and port keeps everything outside the query
import { describe, it, expect } from "vitest";
import { filterQuery } from "../src";

describe("filterQuery", () => {
  it("leaves protocol, auth, host, port and path unchanged", () => {
    expect(
      filterQuery(
        "https://user:pw@example.com:8080/path/to?bar=1&baz=2",
        (key) => key !== "bar",
      ),
    ).toBe("https://user:pw@example.com:8080/path/to?baz=2");
  });
});
