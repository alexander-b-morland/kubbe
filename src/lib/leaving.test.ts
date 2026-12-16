import { describe, expect, it, vi } from "vitest";

// The module also holds the database work; the wording is pure.
vi.mock("@/db", () => ({ db: {} }));

import { translator } from "@/lib/i18n";
import { describeLeaving, type Leaving } from "./leaving";

const none: Leaving = { owes: 0, owed: 0, bookings: 0, dinners: 0, claims: 0, ticks: 0, todos: 0 };
const END = "Answers to what is coming up are removed.";

describe("describeLeaving", () => {
  it("says nothing is owed, and that answers go", () => {
    expect(describeLeaving(none, "kr")).toEqual(["Nothing is owed either way.", END]);
  });

  it("uses the singular for one of each", () => {
    const lines = describeLeaving({ ...none, bookings: 1, dinners: 1, claims: 1, ticks: 1, todos: 1 }, "kr");
    expect(lines).toEqual([
      "Nothing is owed either way.",
      "1 upcoming booking is cancelled.",
      "Cooking or cleaning up for 1 dinner is open again.",
      "1 thing to buy goes back to nobody.",
      "1 thing ticked off but not paid for goes back on the list.",
      "1 to-do becomes anyone's.",
      END,
    ]);
  });

  it("uses the plural for several", () => {
    const lines = describeLeaving({ ...none, bookings: 3, dinners: 2, claims: 4, ticks: 5, todos: 6 }, "kr");
    expect(lines).toContain("3 upcoming bookings are cancelled.");
    expect(lines).toContain("Cooking or cleaning up for 2 dinners is open again.");
    expect(lines).toContain("4 things to buy go back to nobody.");
    expect(lines).toContain("5 things ticked off but not paid for go back on the list.");
    expect(lines).toContain("6 to-dos become anyone's.");
  });

  it("says what is owed, either way, with the amount", () => {
    const owes = describeLeaving({ ...none, owes: 15309 }, "kr");
    expect(owes[0]).toContain("153,09 kr");
    expect(owes).not.toContain("Nothing is owed either way.");
    const owed = describeLeaving({ ...none, owed: 5000 }, "kr");
    expect(owed[0]).toContain("50 kr");
  });

  it("always ends with the answers line, in Norwegian too", () => {
    expect(describeLeaving({ ...none, owes: 100, bookings: 2 }, "kr").at(-1)).toBe(END);
    const nb = describeLeaving({ ...none, bookings: 2 }, "kr", translator("nb"));
    expect(nb.at(-1)).toBe("Svar på det som kommer, fjernes.");
  });
});
