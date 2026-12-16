import { describe, expect, it } from "vitest";
import { assigneeFor, describeDue, describeInterval, periodDays, periodOn, roomKey, startDayFor, stillGathering, turnRefusal } from "./rota";

const weekly = { id: "bathroom", startDay: "2026-11-16", intervalDays: 7 }; // a Monday
const people = ["ida", "knut", "per"];

describe("when a room's rhythm starts", () => {
  it("anchors weekly rooms to the Monday of the week", () => {
    expect(startDayFor("2026-11-16", 7)).toBe("2026-11-16"); // Monday
    expect(startDayFor("2026-11-19", 7)).toBe("2026-11-16"); // Thursday
    expect(startDayFor("2026-11-22", 14)).toBe("2026-11-16"); // Sunday
  });

  it("starts other rhythms on the day itself", () => {
    expect(startDayFor("2026-11-19", 3)).toBe("2026-11-19");
  });
});

describe("periods", () => {
  it("counts whole intervals from the start day", () => {
    expect(periodOn(weekly, "2026-11-16")).toBe(0);
    expect(periodOn(weekly, "2026-11-22")).toBe(0);
    expect(periodOn(weekly, "2026-11-23")).toBe(1);
    expect(periodOn(weekly, "2027-01-04")).toBe(7);
  });

  it("never goes below the first period", () => {
    expect(periodOn(weekly, "2026-11-01")).toBe(0);
  });

  it("knows the first and last day of a period", () => {
    expect(periodDays(weekly, 0)).toEqual({ from: "2026-11-16", to: "2026-11-22" });
    expect(periodDays(weekly, 2)).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(periodDays({ ...weekly, intervalDays: 3 }, 1)).toEqual({ from: "2026-11-19", to: "2026-11-21" });
  });
});

describe("whose turn it is", () => {
  it("goes round in the order people joined", () => {
    const turn = (period: number) => assigneeFor({ period, areaIndex: 0, memberIds: people });
    expect([0, 1, 2, 3, 4].map(turn)).toEqual(["ida", "knut", "per", "ida", "knut"]);
  });

  it("starts each room one person further along", () => {
    const first = (areaIndex: number) => assigneeFor({ period: 0, areaIndex, memberIds: people });
    expect([0, 1, 2, 3].map(first)).toEqual(["ida", "knut", "per", "ida"]);
  });

  it("gives a period to whoever took it over", () => {
    expect(assigneeFor({ period: 0, areaIndex: 0, memberIds: people, takenBy: "per" })).toBe("per");
  });

  it("ignores a takeover by someone who has moved out", () => {
    expect(assigneeFor({ period: 0, areaIndex: 0, memberIds: people, takenBy: "gone" })).toBe("ida");
  });

  it("has nobody when the household is empty", () => {
    expect(assigneeFor({ period: 3, areaIndex: 1, memberIds: [] })).toBeNull();
  });

  it("is always the same person when one person lives alone", () => {
    expect(assigneeFor({ period: 9, areaIndex: 2, memberIds: ["ida"] })).toBe("ida");
  });
});

describe("wording", () => {
  it("describes how often", () => {
    expect(describeInterval(1)).toBe("Every day");
    expect(describeInterval(7)).toBe("Every week");
    expect(describeInterval(14)).toBe("Every 2 weeks");
    expect(describeInterval(3)).toBe("Every 3 days");
  });

  it("describes how long is left", () => {
    expect(describeDue("2026-11-22", "2026-11-22")).toBe("Due today");
    expect(describeDue("2026-11-21", "2026-11-22")).toBe("1 day left");
    expect(describeDue("2026-11-16", "2026-11-22")).toBe("6 days left");
  });
});

describe("turnRefusal", () => {
  const turn = { started: true, holderId: "kari", doneBy: null as string | null, userId: "kari", isAdmin: false };

  it("lets only whoever holds the turn mark it done", () => {
    expect(turnRefusal({ ...turn, action: "done" })).toBeNull();
    expect(turnRefusal({ ...turn, action: "done", userId: "ola" })).toBe("not-yours");
    // Being an admin does not make someone else's turn yours to tick.
    expect(turnRefusal({ ...turn, action: "done", userId: "ola", isAdmin: true })).toBe("not-yours");
  });

  it("makes whoever took the turn over the one who may mark it done", () => {
    expect(turnRefusal({ ...turn, action: "take", userId: "ola" })).toBeNull();
    expect(turnRefusal({ ...turn, holderId: "ola", action: "done", userId: "ola" })).toBeNull();
    expect(turnRefusal({ ...turn, holderId: "ola", action: "done", userId: "kari" })).toBe("not-yours");
  });

  it("lets whoever did it, whoever holds the turn, and an admin undo a done", () => {
    const done = { ...turn, action: "undo" as const, holderId: "kari", doneBy: "ola" };
    expect(turnRefusal({ ...done, userId: "ola" })).toBeNull();
    expect(turnRefusal({ ...done, userId: "kari" })).toBeNull();
    expect(turnRefusal({ ...done, userId: "nora", isAdmin: true })).toBeNull();
    expect(turnRefusal({ ...done, userId: "nora" })).toBe("not-allowed");
  });

  it("refuses everything on a rota that has not started, admin or not", () => {
    for (const action of ["done", "undo", "take", "give-back"] as const) {
      expect(turnRefusal({ ...turn, started: false, action })).toBe("not-started");
      expect(turnRefusal({ ...turn, started: false, action, userId: "ola", isAdmin: true })).toBe("not-started");
    }
  });

  it("leaves a turn that is done with whoever has it", () => {
    expect(turnRefusal({ ...turn, doneBy: "kari", action: "take", userId: "ola" })).toBe("already-done");
    expect(turnRefusal({ ...turn, doneBy: "kari", action: "give-back" })).toBe("already-done");
  });

  it("does nothing, without complaint, when done is pressed twice or there is nothing to undo", () => {
    expect(turnRefusal({ ...turn, doneBy: "kari", action: "done", userId: "ola" })).toBeNull();
    expect(turnRefusal({ ...turn, action: "undo", userId: "ola" })).toBeNull();
  });
});

describe("a household still gathering", () => {
  const created = new Date("2026-11-16T12:00:00Z");

  it("is gathering for the first seven days", () => {
    expect(stillGathering(created, new Date("2026-11-16T12:00:00Z"))).toBe(true);
    expect(stillGathering(created, new Date("2026-11-22T11:59:00Z"))).toBe(true);
  });

  it("is done gathering after that", () => {
    expect(stillGathering(created, new Date("2026-11-23T12:00:00Z"))).toBe(false);
    expect(stillGathering(created, new Date("2026-12-20T12:00:00Z"))).toBe(false);
  });
});

describe("roomKey", () => {
  it("ignores capitals and the spaces around a name", () => {
    expect(roomKey("  Bathroom ")).toBe("bathroom");
    expect(roomKey("BATHROOM")).toBe(roomKey("bathroom"));
    expect(roomKey("Kitchen")).not.toBe(roomKey("Bathroom"));
  });
});

describe("staggering the rooms", () => {
  const turn = (areaIndex: number, memberIds: string[]) => assigneeFor({ period: 0, areaIndex, memberIds });

  it("gives three rooms to three different people when there are three", () => {
    const who = [0, 1, 2].map((index) => turn(index, ["a", "b", "c"]));
    expect(new Set(who).size).toBe(3);
  });

  it("goes round again when there are fewer people than rooms", () => {
    expect([0, 1, 2].map((index) => turn(index, ["a", "b"]))).toEqual(["a", "b", "a"]);
  });
});
