import { describe, expect, it } from "vitest";
import {
  affectedBy,
  AUTO_CONFIRM_DAYS,
  balances,
  between,
  counting,
  daysUntilConfirmed,
  DESCRIPTION_LENGTH,
  leftToPay,
  myTotals,
  openDebts,
  pairwiseDebts,
  reopenedBy,
  repaymentProblem,
  repaymentState,
  settleUp,
  shoppingDescription,
  sharesFor,
  splitEvenly,
  waiting,
  whatChanged,
  type BookEntry,
  type MoneySnapshot,
} from "./money";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.UTC(2026, 11, 1) + days * DAY);

const expense = (paidBy: string, amount: number, sharers: string[]): BookEntry => ({ paidBy, amount, shares: splitEvenly(amount, sharers) });
const repayment = (from: string, to: string, amount: number, state: BookEntry["state"] = "confirmed"): BookEntry => ({
  paidBy: from,
  amount,
  shares: [{ userId: to, amount }],
  isSettlement: true,
  state,
});

/** A small generator, so the property tests are the same every run. */
function random(seed: number) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

function randomBooks(seed: number): BookEntry[] {
  const next = random(seed);
  const people = ["a", "b", "c", "d", "e"].slice(0, 2 + Math.floor(next() * 4));
  const pick = () => people[Math.floor(next() * people.length)];
  return Array.from({ length: 1 + Math.floor(next() * 12) }, () => {
    const amount = 1 + Math.floor(next() * 99_999);
    if (next() < 0.25) {
      const from = pick();
      const to = people.find((person) => person !== from)!;
      return repayment(from, to, amount);
    }
    const sharers = people.filter(() => next() < 0.6);
    return expense(pick(), amount, sharers.length > 0 ? sharers : [pick()]);
  });
}

describe("repaymentState", () => {
  it("reads what the table does not know as confirmed, as rows from before had no state", () => {
    expect(repaymentState("confirmed", at(0), at(0))).toBe("confirmed");
    expect(repaymentState("", at(0), at(0))).toBe("confirmed");
    expect(repaymentState("something-else", at(0), at(0))).toBe("confirmed");
  });

  it("keeps a pending one pending until it is old enough, then counts it", () => {
    expect(repaymentState("pending", at(0), at(0))).toBe("pending");
    expect(repaymentState("pending", at(0), new Date(at(AUTO_CONFIRM_DAYS).getTime() - 1))).toBe("pending");
    expect(repaymentState("pending", at(0), at(AUTO_CONFIRM_DAYS))).toBe("confirmed");
    expect(repaymentState("pending", at(0), at(30))).toBe("confirmed");
  });

  it("never counts a disputed one, however old", () => {
    expect(repaymentState("disputed", at(0), at(0))).toBe("disputed");
    expect(repaymentState("disputed", at(0), at(400))).toBe("disputed");
  });

  it("says how many days are left, never less than one while it waits", () => {
    expect(daysUntilConfirmed(at(0), at(0))).toBe(7);
    expect(daysUntilConfirmed(at(0), new Date(at(0).getTime() + 1))).toBe(7);
    expect(daysUntilConfirmed(at(0), at(6))).toBe(1);
    expect(daysUntilConfirmed(at(0), new Date(at(7).getTime() - 1))).toBe(1);
  });
});

describe("pairwiseDebts", () => {
  it("nets what two people paid for each other, and nothing else", () => {
    const books = [expense("ida", 300, ["ida", "knut", "per"]), expense("knut", 100, ["ida", "knut"])];
    expect(pairwiseDebts(books)).toEqual([
      { from: "per", to: "ida", amount: 100 },
      { from: "knut", to: "ida", amount: 50 },
    ]);
  });

  it("does not pass a debt on through a third person", () => {
    // Thea owes Sindre, and Emil owes Thea the same: netted across the flat Thea is square.
    const books = [expense("sindre", 30864, ["thea"]), expense("thea", 30864, ["emil"])];
    expect(balances(books).get("thea")).toBe(0);
    expect(settleUp(balances(books))).toEqual([{ from: "emil", to: "sindre", amount: 30864 }]);
    expect(pairwiseDebts(books)).toEqual([
      { from: "emil", to: "thea", amount: 30864 },
      { from: "thea", to: "sindre", amount: 30864 },
    ]);
  });

  it("drops a pair that is square, and ignores what someone paid for themselves", () => {
    expect(pairwiseDebts([expense("ida", 100, ["knut"]), expense("knut", 100, ["ida"])])).toEqual([]);
    expect(pairwiseDebts([expense("ida", 100, ["ida"])])).toEqual([]);
  });

  it("gets smaller with a repayment, and turns round when too much came back", () => {
    const owed = expense("ida", 100, ["knut"]);
    expect(pairwiseDebts([owed, repayment("knut", "ida", 40)])).toEqual([{ from: "knut", to: "ida", amount: 60 }]);
    expect(pairwiseDebts([owed, repayment("knut", "ida", 130)])).toEqual([{ from: "ida", to: "knut", amount: 30 }]);
  });

  it("adds up to the same as the balances across the flat, to the øre, whatever the books", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const books = randomBooks(seed);
      const net = balances(books);
      const fromPairs = new Map<string, number>();
      for (const debt of pairwiseDebts(books)) {
        expect(Number.isInteger(debt.amount) && debt.amount > 0).toBe(true);
        fromPairs.set(debt.to, (fromPairs.get(debt.to) ?? 0) + debt.amount);
        fromPairs.set(debt.from, (fromPairs.get(debt.from) ?? 0) - debt.amount);
      }
      for (const [person, amount] of net) expect(fromPairs.get(person) ?? 0, `seed ${seed}, ${person}`).toBe(amount);
      // Each pair appears once, one way round.
      const pairs = pairwiseDebts(books).map((debt) => [debt.from, debt.to].sort().join());
      expect(new Set(pairs).size).toBe(pairs.length);
      // And the simplified payments square the same balances.
      const simple = new Map<string, number>();
      for (const transfer of settleUp(net)) {
        simple.set(transfer.to, (simple.get(transfer.to) ?? 0) + transfer.amount);
        simple.set(transfer.from, (simple.get(transfer.from) ?? 0) - transfer.amount);
      }
      for (const [person, amount] of net) expect(simple.get(person) ?? 0).toBe(amount);
    }
  });

  it("agrees with `between` for every pair", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const books = randomBooks(seed);
      for (const debt of pairwiseDebts(books)) {
        expect(books.reduce((sum, entry) => sum + between(entry, debt.to, debt.from), 0)).toBe(debt.amount);
        expect(books.reduce((sum, entry) => sum + between(entry, debt.from, debt.to), 0)).toBe(-debt.amount);
      }
    }
  });
});

describe("splitting stays exact", () => {
  it("always adds up to the amount, with parts at most one øre apart", () => {
    const next = random(7);
    for (let round = 0; round < 500; round++) {
      const amount = 1 + Math.floor(next() * 999_999_999);
      const people = Array.from({ length: 1 + Math.floor(next() * 20) }, (_, index) => `p${index}`);
      const parts = splitEvenly(amount, people).map((part) => part.amount);
      expect(parts.reduce((sum, part) => sum + part, 0)).toBe(amount);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      expect(parts.every(Number.isInteger)).toBe(true);
    }
  });

  it("refuses an amount each that does not add up by a single øre", () => {
    expect(sharesFor(1000, { kind: "amounts", parts: [{ userId: "a", amount: 333 }, { userId: "b", amount: 666 }] })).toBe("mismatch");
    expect(sharesFor(1000, { kind: "amounts", parts: [{ userId: "a", amount: 334 }, { userId: "b", amount: 666 }] })).toEqual([
      { userId: "a", amount: 334 },
      { userId: "b", amount: 666 },
    ]);
  });
});

describe("openDebts", () => {
  const owed = expense("sindre", 30000, ["thea"]);

  it("leaves the debt whole while a repayment waits, and says how much waits", () => {
    const debts = openDebts([owed, repayment("thea", "sindre", 10000, "pending")], false);
    expect(debts).toEqual([{ from: "thea", to: "sindre", amount: 30000, waiting: 10000 }]);
    expect(leftToPay(debts[0])).toBe(20000);
  });

  it("makes the debt smaller once the repayment is confirmed", () => {
    expect(openDebts([owed, repayment("thea", "sindre", 10000, "confirmed")], false)).toEqual([{ from: "thea", to: "sindre", amount: 20000, waiting: 0 }]);
  });

  it("does not count a disputed repayment at all", () => {
    expect(openDebts([owed, repayment("thea", "sindre", 10000, "disputed")], false)).toEqual([{ from: "thea", to: "sindre", amount: 30000, waiting: 0 }]);
  });

  it("counts several waiting repayments together, never more than the debt", () => {
    const debts = openDebts([owed, repayment("thea", "sindre", 10000, "pending"), repayment("thea", "sindre", 5000, "pending")], false);
    expect(debts[0].waiting).toBe(15000);
    const shrunk = openDebts([expense("sindre", 8000, ["thea"]), repayment("thea", "sindre", 10000, "pending")], false);
    expect(shrunk[0]).toEqual({ from: "thea", to: "sindre", amount: 8000, waiting: 8000 });
    expect(leftToPay(shrunk[0])).toBe(0);
  });

  it("does not let a waiting repayment the other way count", () => {
    expect(openDebts([owed, repayment("sindre", "thea", 10000, "pending")], false)[0].waiting).toBe(0);
  });

  it("shows the fewest payments with Simplify debts, pair by pair without", () => {
    const books = [expense("sindre", 30864, ["thea"]), expense("thea", 30864, ["emil"])];
    expect(openDebts(books, true)).toEqual([{ from: "emil", to: "sindre", amount: 30864, waiting: 0 }]);
    expect(openDebts(books, false).map((debt) => `${debt.from}>${debt.to}`)).toEqual(["emil>thea", "thea>sindre"]);
  });

  it("separates what counts from what waits", () => {
    const books = [owed, repayment("thea", "sindre", 1, "pending"), repayment("thea", "sindre", 2, "disputed"), repayment("thea", "sindre", 3)];
    expect(counting(books).map((entry) => entry.amount)).toEqual([30000, 3]);
    expect(waiting(books).map((entry) => entry.amount)).toEqual([1]);
  });

  it("adds up what one person owes and is owed", () => {
    const books = [expense("sindre", 30864, ["thea"]), expense("thea", 500, ["emil"])];
    expect(myTotals(openDebts(books, false), "thea")).toEqual({ owe: 30864, owed: 500 });
    expect(myTotals(openDebts(books, false), "nobody")).toEqual({ owe: 0, owed: 0 });
  });
});

describe("repaymentProblem", () => {
  const debts = openDebts([expense("sindre", 30000, ["thea"]), repayment("thea", "sindre", 10000, "pending")], false);

  it("takes any part from the smallest unit up to what is left", () => {
    expect(repaymentProblem(debts, "thea", "sindre", 1, 20000)).toBe("ok");
    expect(repaymentProblem(debts, "thea", "sindre", 12345, 20000)).toBe("ok");
    expect(repaymentProblem(debts, "thea", "sindre", 20000, 20000)).toBe("ok");
  });

  it("refuses more than is left, counting what already waits", () => {
    expect(repaymentProblem(debts, "thea", "sindre", 20001, 20000)).toBe("too-much");
    expect(repaymentProblem(debts, "thea", "sindre", 30000, 20000)).toBe("too-much");
  });

  it("refuses nothing, less than nothing and fractions of an øre", () => {
    expect(repaymentProblem(debts, "thea", "sindre", 0, 20000)).toBe("too-much");
    expect(repaymentProblem(debts, "thea", "sindre", -5, 20000)).toBe("too-much");
    expect(repaymentProblem(debts, "thea", "sindre", 0.5, 20000)).toBe("too-much");
  });

  it("refuses when what was on screen is no longer what is left", () => {
    expect(repaymentProblem(debts, "thea", "sindre", 5000, 30000)).toBe("changed");
  });

  it("refuses when nothing is left, the debt is the other way round, or there is none", () => {
    const paid = openDebts([expense("sindre", 30000, ["thea"]), repayment("thea", "sindre", 30000, "pending")], false);
    expect(repaymentProblem(paid, "thea", "sindre", 100, 30000)).toBe("settled");
    expect(repaymentProblem(debts, "sindre", "thea", 100, 20000)).toBe("settled");
    expect(repaymentProblem(debts, "thea", "emil", 100, 20000)).toBe("settled");
    expect(repaymentProblem([], "thea", "sindre", 100, 100)).toBe("settled");
  });

  it("lets the same press through once only", () => {
    // The first press records it as waiting; the second finds less left than its screen showed.
    const after = openDebts([expense("sindre", 30000, ["thea"]), repayment("thea", "sindre", 10000, "pending"), repayment("thea", "sindre", 5000, "pending")], false);
    expect(repaymentProblem(after, "thea", "sindre", 5000, 20000)).toBe("changed");
  });
});

describe("history", () => {
  const pizza: MoneySnapshot = { description: "Pizza", amount: 30000, paidBy: "ida", shares: [{ userId: "ida", amount: 10000 }, { userId: "knut", amount: 20000 }], isSettlement: false };

  it("names everyone a change touches except whoever made it", () => {
    expect(affectedBy(null, pizza, "ida")).toEqual(["knut"]);
    expect(affectedBy(pizza, null, "mei")).toEqual(["ida", "knut"]);
    expect(affectedBy(pizza, { ...pizza, shares: [{ userId: "per", amount: 30000 }] }, "ida")).toEqual(["knut", "per"]);
  });

  it("says what differs between two versions", () => {
    expect(whatChanged(pizza, pizza)).toEqual([]);
    expect(whatChanged(pizza, { ...pizza, shares: [...pizza.shares].reverse() })).toEqual([]);
    expect(whatChanged(pizza, { ...pizza, description: "Pizza on Friday", paidBy: "knut" })).toEqual(["description", "payer"]);
    expect(whatChanged(pizza, { ...pizza, amount: 20000, shares: [{ userId: "ida", amount: 10000 }, { userId: "knut", amount: 10000 }] })).toEqual(["amount", "split"]);
  });

  const paidBack: MoneySnapshot = { description: "Paid back", amount: 20000, paidBy: "knut", shares: [{ userId: "ida", amount: 20000 }], isSettlement: true };
  const event = (kind: string, expenseId: string, day: number, before: MoneySnapshot | null, after: MoneySnapshot | null) => ({ kind, expenseId, at: at(day), before, after });

  it("finds the change that brought a settled debt back", () => {
    const changed = event("changed", "pizza", 5, pizza, { ...pizza, amount: 40000, shares: [{ userId: "ida", amount: 10000 }, { userId: "knut", amount: 30000 }] });
    const events = [event("added", "pizza", 1, null, pizza), event("repaid", "r1", 2, null, paidBack), event("confirmed", "r1", 3, paidBack, paidBack), changed];
    expect(reopenedBy(events, "knut", "ida")).toBe(changed);
    expect(reopenedBy(events, "ida", "knut")).toBe(changed);
    // Someone it is not between sees nothing.
    expect(reopenedBy(events, "per", "ida")).toBeUndefined();
  });

  it("finds a removal too, and takes the latest", () => {
    const changed = event("changed", "pizza", 5, pizza, { ...pizza, amount: 40000, shares: [{ userId: "knut", amount: 40000 }] });
    const removed = event("removed", "pizza", 6, pizza, null);
    expect(reopenedBy([event("repaid", "r1", 2, null, paidBack), changed, removed], "knut", "ida")).toBe(removed);
  });

  it("says nothing when they never settled, or nothing moved since", () => {
    const changed = event("changed", "pizza", 5, pizza, { ...pizza, amount: 40000, shares: [{ userId: "knut", amount: 40000 }] });
    expect(reopenedBy([event("added", "pizza", 1, null, pizza), changed], "knut", "ida")).toBeUndefined();
    expect(reopenedBy([changed, event("repaid", "r1", 6, null, paidBack)], "knut", "ida")).toBeUndefined();
    // Only the description changed: nothing moved between the two.
    expect(reopenedBy([event("repaid", "r1", 2, null, paidBack), event("changed", "pizza", 5, pizza, { ...pizza, description: "Pizza on Friday" })], "knut", "ida")).toBeUndefined();
  });

  it("does not blame an expense that was added after they settled", () => {
    const later: MoneySnapshot = { ...pizza, description: "Beer" };
    const events = [event("repaid", "r1", 2, null, paidBack), event("added", "beer", 3, null, later), event("changed", "beer", 4, later, { ...later, amount: 100, shares: [{ userId: "knut", amount: 100 }] })];
    expect(reopenedBy(events, "knut", "ida")).toBeUndefined();
  });
});

describe("shoppingDescription", () => {
  it("lists what was bought when it fits", () => {
    expect(shoppingDescription(["Oat milk", "Bread"])).toBe("Shopping: Oat milk, Bread");
  });

  it("counts the rest when it does not, and always fits the expense form", () => {
    const names = ["Milk", "Eggs", "Bread", "Butter", "Cheese", "Coffee", "Toilet paper", "Dish soap", "Tomatoes", "Onions", "Garlic", "Pasta", "Rice", "Olive oil", "Salt"];
    const text = shoppingDescription(names);
    expect(text.length).toBeLessThanOrEqual(DESCRIPTION_LENGTH);
    expect(text).toMatch(/^Shopping: Milk, Eggs, .* and \d+ more$/);
    const shown = text.replace(/^Shopping: | and \d+ more$/g, "").split(", ").length;
    expect(shown + Number(text.match(/and (\d+) more/)![1])).toBe(names.length);
  });

  it("says '1 more' for one, and cuts a single name too long to fit", () => {
    expect(shoppingDescription(["a".repeat(40), "b".repeat(40)])).toBe(`Shopping: ${"a".repeat(40)} and 1 more`);
    const cut = shoppingDescription(["x".repeat(80)]);
    expect(cut.length).toBe(DESCRIPTION_LENGTH);
    expect(cut.endsWith("…")).toBe(true);
    for (let count = 1; count <= 40; count++) {
      expect(shoppingDescription(Array.from({ length: count }, (_, index) => `Thing number ${index} with a long name`)).length).toBeLessThanOrEqual(DESCRIPTION_LENGTH);
    }
  });
});
