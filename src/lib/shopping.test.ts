import { describe, expect, it, vi } from "vitest";

// The module holds the database work too; the rule tested here is pure.
vi.mock("@/db", () => ({ db: {} }));

import { mayRemoveItem } from "./shopping";

describe("mayRemoveItem", () => {
  const free = { claimedBy: null, boughtBy: null, boughtAt: null };

  it("lets anyone take off what nobody has claimed or bought", () => {
    expect(mayRemoveItem(free, "ola", false)).toBe(true);
  });

  it("keeps a claimed item for whoever claimed it, or an admin", () => {
    const claimed = { ...free, claimedBy: "kari" };
    expect(mayRemoveItem(claimed, "kari", false)).toBe(true);
    expect(mayRemoveItem(claimed, "ola", false)).toBe(false);
    expect(mayRemoveItem(claimed, "ola", true)).toBe(true);
  });

  it("keeps a bought item for whoever bought it, whoever had claimed it before", () => {
    const bought = { claimedBy: "ola", boughtBy: "kari", boughtAt: new Date() };
    expect(mayRemoveItem(bought, "kari", false)).toBe(true);
    expect(mayRemoveItem(bought, "ola", false)).toBe(false);
    expect(mayRemoveItem(bought, "nora", true)).toBe(true);
  });

  it("holds nobody back for a buyer who has moved out", () => {
    expect(mayRemoveItem({ claimedBy: null, boughtBy: null, boughtAt: new Date() }, "ola", false)).toBe(true);
  });
});
