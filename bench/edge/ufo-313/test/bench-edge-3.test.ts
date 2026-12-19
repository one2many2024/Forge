// bench edge case: multi-segment base whose last segment is a prefix of the input segment
import { describe, it, expect } from "vitest";
import { withoutBase } from "../src";

describe("withoutBase", () => {
  it("leaves the input unchanged when the last base segment only partially matches", () => {
    expect(withoutBase("/app/v1beta/users", "/app/v1/")).toBe(
      "/app/v1beta/users",
    );
  });
});
