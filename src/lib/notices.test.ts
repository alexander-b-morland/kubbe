import { describe, expect, it, vi } from "vitest";

// The module also holds the database work; the sentence is pure.
vi.mock("@/db", () => ({ db: {} }));

import { translator } from "@/lib/i18n";
import { describeNotice, NOTICE_KINDS } from "./notices";

const nameOf = (userId: string) => ({ kari: "Kari", ola: "Ola" })[userId] ?? "Someone who moved out";

describe("describeNotice", () => {
  it("says who made you an admin", () => {
    expect(describeNotice({ kind: "made-admin", actorId: "kari", data: {} }, nameOf)).toBe(
      "Kari made you an admin. You can now change the rules and who lives here.",
    );
  });

  it("says who took the admin role away", () => {
    expect(describeNotice({ kind: "made-member", actorId: "ola", data: {} }, nameOf)).toBe(
      "Ola took away your admin role. You can no longer change the rules or who lives here.",
    );
  });

  it("still reads right when whoever did it is gone", () => {
    expect(describeNotice({ kind: "made-member", actorId: null, data: {} }, nameOf)).toMatch(/^Someone who moved out took away/);
    expect(describeNotice({ kind: "made-admin", actorId: "gone", data: {} }, nameOf)).toMatch(/^Someone who moved out made you/);
  });

  // The values a kind's sentence needs; a kind that needs none is not listed.
  const sample: Record<string, Record<string, string | number>> = {
    "booking-cancelled": { what: "Shower", day: "2026-12-01", time: "07:20" },
    "todo-released": { who: "Kari", what: "Buy bulbs" },
  };

  it("says which booking an admin cancelled", () => {
    expect(describeNotice({ kind: "booking-cancelled", actorId: "kari", data: sample["booking-cancelled"] }, nameOf)).toBe(
      "Kari cancelled your booking of Shower, Tue 1 Dec at 07:20.",
    );
  });

  it("says a to-do is for anyone when its owner moved out", () => {
    expect(describeNotice({ kind: "todo-released", actorId: null, data: sample["todo-released"] }, nameOf)).toBe(
      'Kari moved out, so the to-do "Buy bulbs" is now for anyone.',
    );
  });

  it("has a sentence for every kind, in Norwegian too", () => {
    const nb = translator("nb");
    for (const kind of NOTICE_KINDS) {
      const data = sample[kind] ?? {};
      const english = describeNotice({ kind, actorId: "kari", data }, nameOf);
      const norwegian = describeNotice({ kind, actorId: "kari", data }, nameOf, nb);
      expect(english).toContain("Kari");
      expect(norwegian).toContain("Kari");
      expect(english).not.toBeNull();
      expect(norwegian).not.toBe(english);
    }
  });

  it("words a money notice for whoever reads it", () => {
    const expense = { what: "Pizza", amount: 30000, currency: "kr", paidBy: "kari", part: 10000 };
    expect(describeNotice({ kind: "expense-added", actorId: "kari", userId: "ola", data: expense }, nameOf)).toBe("Kari added Pizza, 300 kr. Your part is 100 kr.");
    expect(describeNotice({ kind: "expense-added", actorId: "ola", userId: "kari", data: expense }, nameOf)).toBe("Ola added Pizza, 300 kr, as paid by you.");
    expect(describeNotice({ kind: "expense-changed", actorId: "kari", userId: "ola", data: { ...expense, part: 0 } }, nameOf)).toBe(
      "Kari changed Pizza, 300 kr. See what it does to what you owe.",
    );
    const repayment = { amount: 2050, currency: "kr", from: "ola", to: "kari" };
    // Ola says he paid: Kari is asked.
    expect(describeNotice({ kind: "repayment-recorded", actorId: "ola", userId: "kari", data: repayment }, nameOf)).toBe(
      "Ola says you have been paid back 20,50 kr. Confirm it, or say it never arrived.",
    );
    // Kari records it herself: Ola is told it counts.
    expect(describeNotice({ kind: "repayment-recorded", actorId: "kari", userId: "ola", data: repayment }, nameOf)).toBe("Kari recorded getting 20,50 kr back from you.");
    expect(describeNotice({ kind: "repayment-removed", actorId: "kari", userId: "ola", data: repayment }, nameOf)).toBe("Kari removed your repayment of 20,50 kr to Kari.");
    expect(describeNotice({ kind: "repayment-removed", actorId: "ola", userId: "kari", data: repayment }, nameOf)).toBe("Ola removed the repayment of 20,50 kr from Ola to you.");
  });

  it("leaves out a kind it does not know", () => {
    expect(describeNotice({ kind: "from-the-future", actorId: "kari", data: {} }, nameOf)).toBeNull();
  });
});
