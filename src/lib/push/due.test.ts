import { describe, expect, it } from "vitest";
import { translator } from "@/lib/i18n";
import {
  cleaningReminders,
  composeMessage,
  dinnerReminders,
  dueNow,
  lookAhead,
  sentKey,
  wordReminder,
  type DinnerFact,
  type Reminder,
  type TurnFact,
} from "./due";

const OSLO = "Europe/Oslo";
const DAY = 86_400;
const at = (iso: string) => new Date(iso);

const dinner = (over: Partial<DinnerFact> = {}): DinnerFact => ({
  id: "d1",
  day: "2026-11-20",
  time: 18 * 60,
  cancelled: false,
  cookId: "kari",
  cleanerId: "ola",
  dish: "Tacos",
  going: ["kari", "ola", "nils"],
  answered: ["kari", "ola", "nils", "per"],
  ...over,
});
const members = ["kari", "ola", "nils", "per", "liv"];
const forDinner = (over: Partial<DinnerFact> = {}) => dinnerReminders({ timeZone: OSLO, memberIds: members, dinners: [dinner(over)] });
const find = (reminders: Reminder[], userId: string) => reminders.filter((reminder) => reminder.userId === userId);

describe("dinner reminders", () => {
  it("reminds the cook three hours before, in the household's zone", () => {
    const [cook] = find(forDinner(), "kari");
    expect(cook.key).toBe("dinner:d1:cook");
    // 18:00 in Oslo in November is 17:00 UTC.
    expect(cook.until.toISOString()).toBe("2026-11-20T17:00:00.000Z");
    expect(cook.dueAt.toISOString()).toBe("2026-11-20T14:00:00.000Z");
    expect(cook.href).toBe("/dinner/d1");
    expect(find(forDinner(), "kari")).toHaveLength(1);
  });

  it("reminds everyone else who is in an hour before, and says who cleans up", () => {
    const [cleaner] = find(forDinner(), "ola");
    const [guest] = find(forDinner(), "nils");
    expect(cleaner.key).toBe("dinner:d1:soon");
    expect(cleaner.dueAt.toISOString()).toBe("2026-11-20T16:00:00.000Z");
    expect(cleaner.what).toMatchObject({ kind: "dinner", cleansUp: true });
    expect(guest.what).toMatchObject({ kind: "dinner", cleansUp: false });
  });

  it("asks whoever has not answered the evening before, and nobody who said no", () => {
    const reminders = forDinner();
    expect(find(reminders, "per")).toEqual([]);
    const [ask] = find(reminders, "liv");
    expect(ask.key).toBe("dinner:d1:answer");
    expect(ask.dueAt.toISOString()).toBe("2026-11-19T17:00:00.000Z");
    expect(ask.until.toISOString()).toBe("2026-11-20T17:00:00.000Z");
  });

  it("asks nobody about a dinner nobody is in for, and says nothing of one called off", () => {
    expect(forDinner({ cookId: null, cleanerId: null, going: [], answered: [] })).toEqual([]);
    expect(forDinner({ cancelled: true })).toEqual([]);
  });

  it("counts whoever cooks or cleans up as in, and leaves out people who moved out", () => {
    const reminders = forDinner({ going: ["gone"], answered: ["gone"] });
    expect(find(reminders, "gone")).toEqual([]);
    expect(find(reminders, "kari").map((reminder) => reminder.key)).toEqual(["dinner:d1:cook"]);
    expect(find(reminders, "ola").map((reminder) => reminder.key)).toEqual(["dinner:d1:soon"]);
    expect(find(reminders, "nils").map((reminder) => reminder.key)).toEqual(["dinner:d1:answer"]);
  });

  it("keeps the dinner's time on the clock across the day the clocks change", () => {
    // 25 October 2026: Oslo goes from UTC+2 to UTC+1 at 03:00.
    const [cook] = find(forDinner({ day: "2026-10-25" }), "kari");
    expect(cook.until.toISOString()).toBe("2026-10-25T17:00:00.000Z");
    const [ask] = find(forDinner({ day: "2026-10-25" }), "liv");
    // The evening before is still summer time: 18:00 is 16:00 UTC.
    expect(ask.dueAt.toISOString()).toBe("2026-10-24T16:00:00.000Z");
  });
});

const turn = (over: Partial<TurnFact> = {}): TurnFact => ({
  areaId: "bath",
  name: "Bathroom",
  period: 4,
  from: "2026-11-16",
  to: "2026-11-22",
  assigneeId: "kari",
  done: false,
  takenOver: false,
  started: true,
  ...over,
});
const forTurn = (over: Partial<TurnFact> = {}) => cleaningReminders({ timeZone: OSLO, turns: [turn(over)] });

describe("cleaning reminders", () => {
  it("reminds on the first morning and again on the last day", () => {
    const [start, last] = forTurn();
    expect(start).toMatchObject({ userId: "kari", key: "clean:bath:4:start", href: "/cleaning" });
    expect(start.dueAt.toISOString()).toBe("2026-11-16T08:00:00.000Z");
    expect(start.until.toISOString()).toBe("2026-11-22T08:00:00.000Z");
    expect(last.key).toBe("clean:bath:4:last");
    expect(last.dueAt.toISOString()).toBe("2026-11-22T08:00:00.000Z");
    expect(last.until.toISOString()).toBe("2026-11-22T23:00:00.000Z");
  });

  it("says nothing of a turn that is done, has nobody, or has not started", () => {
    expect(forTurn({ done: true })).toEqual([]);
    expect(forTurn({ assigneeId: null })).toEqual([]);
    expect(forTurn({ started: false })).toEqual([]);
  });

  it("does not tell someone about a turn they took over themselves, but still reminds on the last day", () => {
    expect(forTurn({ takenOver: true }).map((reminder) => reminder.key)).toEqual(["clean:bath:4:last"]);
  });

  it("reminds once for a daily chore", () => {
    const reminders = forTurn({ from: "2026-11-20", to: "2026-11-20", period: 9 });
    expect(reminders.map((reminder) => reminder.key)).toEqual(["clean:bath:9:start"]);
    expect(reminders[0].until.toISOString()).toBe("2026-11-20T23:00:00.000Z");
  });

  it("gives each period its own key", () => {
    expect(forTurn({ period: 5 })[0].key).not.toBe(forTurn({ period: 4 })[0].key);
  });
});

describe("how far ahead a run looks", () => {
  it("assumes a day when it has nothing to go by", () => {
    expect(lookAhead(at("2026-11-20T06:00:00Z"), null, null)).toEqual({ seconds: Math.round(DAY * 1.05), gapSeconds: null });
  });

  it("looks as far as the runs are apart", () => {
    const tenMinutes = lookAhead(at("2026-11-20T06:10:00Z"), at("2026-11-20T06:00:00Z"), 600);
    expect(tenMinutes).toEqual({ seconds: 630, gapSeconds: 600 });
    expect(lookAhead(at("2026-11-21T06:30:00Z"), at("2026-11-20T06:00:00Z"), DAY).gapSeconds).toBe(DAY + 1800);
  });

  it("is not shortened by one extra call by hand, or by the same run arriving twice", () => {
    expect(lookAhead(at("2026-11-20T12:00:00Z"), at("2026-11-20T06:00:00Z"), DAY).seconds).toBe(Math.round(DAY * 1.05));
    expect(lookAhead(at("2026-11-20T06:00:02Z"), at("2026-11-20T06:00:00Z"), DAY).seconds).toBe(Math.round(DAY * 1.05));
    // The day after the extra call, the longer of the two gaps still decides.
    expect(lookAhead(at("2026-11-21T06:00:00Z"), at("2026-11-20T12:00:00Z"), 6 * 3600).seconds).toBe(Math.round(18 * 3600 * 1.05));
  });

  it("never looks further than a day and a half, or less than a minute", () => {
    expect(lookAhead(at("2026-11-27T06:00:00Z"), at("2026-11-20T06:00:00Z"), DAY).seconds).toBe(Math.round(1.5 * DAY * 1.05));
    expect(lookAhead(at("2026-11-20T06:00:01Z"), at("2026-11-20T06:00:00Z"), 1).seconds).toBe(63);
  });
});

describe("what is sent in a run", () => {
  const all = [...forDinner(), ...forTurn({ from: "2026-11-20", to: "2026-11-26" })];
  const run = (now: string, aheadSeconds: number, sent: string[] = [], reminders = all) =>
    dueNow({ reminders, now: at(now), aheadSeconds, timeZone: OSLO, sent: new Set(sent) }).map(sentKey);

  it("called once a day, sends the day's reminders in the morning", () => {
    // 07:00 in Oslo. Everything about tonight's dinner and today's turn, at once.
    expect(run("2026-11-20T06:00:00Z", DAY).sort()).toEqual(
      ["kari clean:bath:4:start", "kari dinner:d1:cook", "liv dinner:d1:answer", "nils dinner:d1:soon", "ola dinner:d1:soon"].sort(),
    );
    // The morning before, only the question for tomorrow falls within the day ahead.
    expect(run("2026-11-19T06:00:00Z", DAY)).toEqual(["liv dinner:d1:answer"]);
  });

  it("called every ten minutes, sends each at its own time", () => {
    expect(run("2026-11-20T06:00:00Z", 600)).toEqual(["liv dinner:d1:answer"]);
    expect(run("2026-11-20T07:55:00Z", 600, ["liv dinner:d1:answer"])).toEqual(["kari clean:bath:4:start"]);
    expect(run("2026-11-20T13:45:00Z", 600, ["liv dinner:d1:answer", "kari clean:bath:4:start"])).toEqual([]);
    expect(run("2026-11-20T13:55:00Z", 600, ["liv dinner:d1:answer", "kari clean:bath:4:start"])).toEqual(["kari dinner:d1:cook"]);
    expect(run("2026-11-20T16:00:00Z", 600, ["liv dinner:d1:answer", "kari clean:bath:4:start", "kari dinner:d1:cook"]).sort()).toEqual(
      ["nils dinner:d1:soon", "ola dinner:d1:soon"],
    );
  });

  it("never sends what was sent, to that person", () => {
    const first = run("2026-11-20T06:00:00Z", DAY);
    expect(run("2026-11-20T06:00:05Z", DAY, first)).toEqual([]);
    // The same key for someone else is another reminder.
    expect(run("2026-11-20T16:30:00Z", 600, ["ola dinner:d1:soon"])).toContain("nils dinner:d1:soon");
  });

  it("sends each reminder once even if it is listed twice", () => {
    expect(run("2026-11-20T16:30:00Z", 600, [], [...forDinner(), ...forDinner()]).filter((key) => key === "nils dinner:d1:soon")).toHaveLength(1);
  });

  it("says nothing once it is too late", () => {
    expect(run("2026-11-20T17:00:00Z", 600).filter((key) => key.includes("dinner"))).toEqual([]);
  });

  it("waits for the morning at night when a later run is in time", () => {
    // 23:30 in Oslo, runs every ten minutes: the question about tomorrow can wait.
    expect(run("2026-11-19T22:30:00Z", 600)).toEqual([]);
    expect(run("2026-11-20T06:00:00Z", 600)).toEqual(["liv dinner:d1:answer"]);
  });

  it("sends at night when the next run would be too late", () => {
    // Called once a day at 01:00 in Oslo: the morning is not coming before dinner.
    expect(run("2026-11-20T00:00:00Z", DAY)).toContain("kari dinner:d1:cook");
  });
});

describe("the words", () => {
  const nb = translator("nb");
  const today = "2026-11-20";

  it("says each reminder as a sentence", () => {
    expect(wordReminder({ kind: "cook", day: today, time: 1080, dish: "Tacos" }, today, OSLO)).toBe("You cook today at 18:00: Tacos.");
    expect(wordReminder({ kind: "cook", day: today, time: 1080, dish: null }, today, OSLO)).toBe("You cook dinner today at 18:00.");
    expect(wordReminder({ kind: "dinner", day: today, time: 1110, dish: null, cleansUp: true }, today, OSLO)).toBe("Dinner today at 18:30. You clean up after.");
    expect(wordReminder({ kind: "answer", day: "2026-11-21", time: 1080 }, today, OSLO)).toBe("Dinner tomorrow at 18:00: are you in?");
    expect(wordReminder({ kind: "turn", room: "Bathroom", lastDay: "2026-11-26", oneDay: false }, today, OSLO)).toBe("Bathroom is your turn, until Thu 26 Nov.");
    expect(wordReminder({ kind: "turn", room: "Trash", lastDay: today, oneDay: true }, today, OSLO)).toBe("Trash is your turn today.");
    expect(wordReminder({ kind: "last-day", room: "Bathroom" }, today, OSLO)).toBe("Last day for your turn: Bathroom.");
  });

  it("says them in Norwegian to a Norwegian reader", () => {
    expect(wordReminder({ kind: "cook", day: today, time: 1080, dish: "Taco" }, today, OSLO, nb)).toBe("Du lager middag i dag kl. 18:00: Taco.");
    expect(wordReminder({ kind: "answer", day: "2026-11-21", time: 1080 }, today, OSLO, nb)).toBe("Middag i morgen kl. 18:00: er du med?");
    expect(wordReminder({ kind: "last-day", room: "Bad" }, today, OSLO, nb)).toBe("Siste dag for turen din: Bad.");
  });

  it("makes one message of one reminder, opening its screen", () => {
    const [cook] = find(forDinner(), "kari");
    expect(composeMessage([cook], "Kollektivet", today, OSLO)).toEqual({
      title: "Kollektivet",
      body: "You cook today at 18:00: Tacos.",
      url: "/dinner/d1",
      tag: "dinner:d1:cook",
    });
  });

  it("makes one message of several, soonest first, opening Home", () => {
    const mine = [...forTurn({ from: today, to: "2026-11-26" }).slice(0, 1), ...find(forDinner(), "kari")];
    const message = composeMessage(mine, "Kollektivet", today, OSLO);
    expect(message.body).toBe("You cook today at 18:00: Tacos.\nBathroom is your turn, until Thu 26 Nov.");
    expect(message.url).toBe("/home");
    expect(message.tag).toBe("summary:2026-11-20");
  });

  it("spells out four and counts the rest", () => {
    const many = ["a", "b", "c", "d", "e", "f"].flatMap((areaId) => forTurn({ areaId, name: areaId, from: today, to: today }));
    const lines = composeMessage(many, "Kollektivet", today, OSLO).body.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe("And 2 more.");
    expect(composeMessage(many.slice(0, 5), "Kollektivet", today, OSLO).body.split("\n")[4]).toBe("And 1 more.");
  });
});
