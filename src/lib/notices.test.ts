import { describe, expect, it, vi } from "vitest";

// The module also holds the database work; the sentence is pure.
vi.mock("@/db", () => ({ db: {} }));

import { translator } from "@/lib/i18n";
import { describeGroup, describeNotice, groupNotices, NOTICE_KINDS, topicOf, type NoticeTopic } from "./notices";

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
    "bookings-cancelled": { what: "Shower", count: 1, day: "2026-12-01", time: "07:20", why: "off" },
    "dinner-called-off": { day: "2026-12-01" },
    "dinner-back": { day: "2026-12-01" },
    "dish-decided": { day: "2026-12-01", dish: "Lasagne" },
    "dish-reopened": { day: "2026-12-01" },
    "item-removed": { what: "Oat milk", item: "x" },
    "turn-taken": { what: "Bathroom" },
    "turn-given-back": { what: "Bathroom" },
    "turn-done": { what: "Bathroom" },
    "turn-undone": { what: "Bathroom" },
    "turn-yours": { what: "Bathroom" },
    "turn-moved": { what: "Bathroom" },
    "member-joined": { who: "Kari" },
    "member-left": { who: "Kari" },
    "member-removed": { who: "Nora" },
    "happening-removed": { what: "Board games", day: "2026-12-01" },
  };
  const say = (kind: string, data: Record<string, string | number> = sample[kind] ?? {}, actorId: string | null = "kari") => describeNotice({ kind, actorId, data }, nameOf);

  it("says what became of a dinner", () => {
    expect(say("dinner-called-off")).toBe("Kari called off dinner on Tue 1 Dec.");
    expect(say("dinner-back")).toBe("Kari put dinner on Tue 1 Dec back on.");
    expect(say("dish-decided")).toBe("Kari decided on Lasagne for dinner on Tue 1 Dec.");
    expect(say("dish-reopened")).toBe("Kari opened the vote again for dinner on Tue 1 Dec.");
  });

  it("says what was taken off the shopping list", () => {
    expect(say("item-removed")).toBe("Kari took Oat milk off the shopping list.");
  });

  it("says what became of a cleaning turn", () => {
    expect(say("turn-taken")).toBe("Kari took over your turn: Bathroom.");
    expect(say("turn-given-back")).toBe("Kari gave your turn back to you: Bathroom.");
    expect(say("turn-done")).toBe("Kari did your turn: Bathroom.");
    expect(say("turn-undone")).toBe("Kari marked Bathroom as not done after all.");
    expect(say("turn-yours")).toBe("Kari dealt the turns out again. Bathroom is yours now.");
    expect(say("turn-moved")).toBe("Kari dealt the turns out again. Bathroom is no longer yours.");
  });

  it("says why bookings went, one or several", () => {
    const one = sample["bookings-cancelled"];
    expect(say("bookings-cancelled", one)).toBe("Kari switched off Shower. Your booking Tue 1 Dec at 07:20 was cancelled.");
    expect(say("bookings-cancelled", { ...one, count: 3 })).toBe("Kari switched off Shower. Your 3 bookings were cancelled, the first Tue 1 Dec at 07:20.");
    expect(say("bookings-cancelled", { ...one, why: "removed" })).toBe("Kari removed Shower. Your booking Tue 1 Dec at 07:20 went with it.");
    expect(say("bookings-cancelled", { ...one, why: "removed", count: 2 })).toBe("Kari removed Shower. Your 2 bookings went with it, the first Tue 1 Dec at 07:20.");
    expect(say("bookings-cancelled", { ...one, why: "times" })).toBe("Kari changed the times for Shower. Your booking Tue 1 Dec at 07:20 no longer fits and was cancelled.");
    expect(say("bookings-cancelled", { ...one, why: "times", count: 2 })).toBe(
      "Kari changed the times for Shower. 2 of your bookings no longer fit and were cancelled, the first Tue 1 Dec at 07:20.",
    );
    expect(say("bookings-cancelled", { ...one, why: "zone" })).toBe("Kari changed the time zone. Your booking of Shower, Tue 1 Dec at 07:20, could not be kept.");
    expect(say("bookings-cancelled", { ...one, why: "zone", count: 2 })).toBe(
      "Kari changed the time zone. 2 of your bookings of Shower could not be kept, the first Tue 1 Dec at 07:20.",
    );
  });

  it("says who moved in, moved out or was removed, by the name kept in the notice", () => {
    expect(say("member-joined")).toBe("Kari moved in.");
    // Whoever left is no longer here to be looked up, and did it themselves: no actor.
    expect(say("member-left", { who: "Nora" }, null)).toBe("Nora moved out.");
    expect(say("member-removed")).toBe("Kari removed Nora from the household.");
  });

  it("says which happening was called off", () => {
    expect(say("happening-removed")).toBe("Kari called off Board games, Tue 1 Dec.");
  });

  it("reads as a sentence even when a value is missing", () => {
    for (const kind of NOTICE_KINDS) {
      const bare = describeNotice({ kind, actorId: null, data: {} }, nameOf);
      expect(bare).not.toBeNull();
      expect(bare).not.toMatch(/undefined|null|NaN/);
    }
  });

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

  it("has a Norwegian sentence for every way bookings went", () => {
    const nb = translator("nb");
    for (const why of ["off", "removed", "times", "zone"]) {
      for (const count of [1, 3]) {
        const data = { ...sample["bookings-cancelled"], why, count };
        expect(describeNotice({ kind: "bookings-cancelled", actorId: "kari", data }, nameOf, nb)).not.toBe(describeNotice({ kind: "bookings-cancelled", actorId: "kari", data }, nameOf));
      }
    }
  });
});

describe("groupNotices", () => {
  const of = (...kinds: string[]) => kinds.map((kind, index) => ({ id: index, kind }));

  it("says a few each in full", () => {
    const lines = groupNotices(of("expense-added", "expense-changed", "turn-taken", "made-admin", "item-removed"));
    expect(lines.map((line) => line.type)).toEqual(["one", "one", "one", "one", "one"]);
  });

  it("counts the ones about the same thing once there are many, where the newest of them was", () => {
    const lines = groupNotices(of("turn-taken", "expense-added", "expense-changed", "item-removed", "repayment-recorded", "turn-done"));
    expect(lines.map((line) => (line.type === "group" ? `${line.topic}:${line.notices.length}` : line.notice.kind))).toEqual(["cleaning:2", "money:3", "item-removed"]);
    // Every notice is still accounted for, so "Got it" marks them all.
    expect(lines.flatMap((line) => (line.type === "group" ? line.notices : [line.notice])).map((each) => each.id).sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("leaves out kinds it does not know, and does not count them", () => {
    expect(groupNotices(of("from-the-future", "made-admin"))).toEqual([{ type: "one", notice: { id: 1, kind: "made-admin" } }]);
    expect(groupNotices(of("a", "b", "c", "d", "e", "f"))).toEqual([]);
    expect(topicOf("from-the-future")).toBeNull();
    expect(topicOf("constructor")).toBeNull();
  });

  it("has a topic for every kind and a line for every topic, in Norwegian too", () => {
    const nb = translator("nb");
    const topics = new Set<NoticeTopic>();
    for (const kind of NOTICE_KINDS) topics.add(topicOf(kind)!);
    expect(topics.has(null as never)).toBe(false);
    for (const topic of topics) {
      expect(describeGroup(topic, 3)).toMatch(/^3 /);
      expect(describeGroup(topic, 3, nb)).not.toBe(describeGroup(topic, 3));
    }
    expect(describeGroup("money", 3)).toBe("3 changes to what you owe or are owed");
  });
});
