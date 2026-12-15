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

  it("has a sentence for every kind, in Norwegian too", () => {
    const nb = translator("nb");
    for (const kind of NOTICE_KINDS) {
      const english = describeNotice({ kind, actorId: "kari", data: {} }, nameOf);
      const norwegian = describeNotice({ kind, actorId: "kari", data: {} }, nameOf, nb);
      expect(english).toContain("Kari");
      expect(norwegian).toContain("Kari");
      expect(norwegian).not.toBe(english);
    }
  });

  it("leaves out a kind it does not know", () => {
    expect(describeNotice({ kind: "from-the-future", actorId: "kari", data: {} }, nameOf)).toBeNull();
  });
});
