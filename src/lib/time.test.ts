import { describe, expect, it } from "vitest";
import { isDay } from "./time";

describe("isDay", () => {
  it("accepts real calendar days, leap days included", () => {
    expect(isDay("2026-02-28")).toBe(true);
    expect(isDay("2028-02-29")).toBe(true);
    expect(isDay("2026-12-31")).toBe(true);
  });

  it("refuses a day the month does not have", () => {
    for (const value of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-01-00"]) {
      expect(isDay(value), value).toBe(false);
    }
  });

  it("refuses anything but the exact shape", () => {
    for (const value of ["2026-1-1", "2026-02-28T00:00", "", " 2026-02-28", "2026-02-28 ", 20260228, null, undefined]) {
      expect(isDay(value), String(value)).toBe(false);
    }
  });
});
