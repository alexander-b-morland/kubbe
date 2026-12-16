import { describe, expect, it } from "vitest";
import { isAppPath, safeNextPath, signInPathFor } from "./safe-next";

const UUID = "0b9f3c1e-5a27-4d8e-9c61-2f7a8e4b1d03";
const FALLBACK = "/fallback";
const next = (value: unknown) => safeNextPath(value, FALLBACK);

describe("where to go after signing in", () => {
  it("accepts an invite link", () => {
    expect(next("/join/ABCD2F")).toBe("/join/ABCD2F");
    expect(next("/join/abcd2f")).toBe("/join/abcd2f");
  });

  it("accepts each of the app's own screens", () => {
    for (const path of ["/board", "/calendar", "/home", "/settings/rules", "/shopping", "/expenses", "/happenings", "/profile"]) {
      expect(next(path), path).toBe(path);
    }
    expect(next(`/dinner/${UUID}`)).toBe(`/dinner/${UUID}`);
    expect(next("/people/abc123XYZ")).toBe("/people/abc123XYZ");
    expect(next(`/people/${UUID}`)).toBe(`/people/${UUID}`);
    expect(next("/expenses/with/abc123XYZ")).toBe("/expenses/with/abc123XYZ");
  });

  it("keeps the query values a screen reads", () => {
    expect(next("/calendar?view=week&day=2026-12-01")).toBe("/calendar?view=week&day=2026-12-01");
    expect(next(`/shower?shower=${UUID}&day=2026-12-01`)).toBe(`/shower?shower=${UUID}&day=2026-12-01`);
    expect(next("/calendar?month=2026-12&who=abc123")).toBe("/calendar?month=2026-12&who=abc123");
  });

  it("puts the query together again from the checked parts", () => {
    expect(next("/calendar?&view=day&&")).toBe("/calendar?view=day");
    expect(next("/calendar?")).toBe("/calendar");
  });

  it("falls back for anything else inside the site", () => {
    for (const path of ["/admin", "/api/auth", "/onboarding", "/_next/x", "/join/", "/join/ABCD2F/extra", `/dinner/${UUID}/x`, "/dinner/not-a-uuid", "/"]) {
      expect(next(path), path).toBe(FALLBACK);
    }
  });

  it("falls back for an unknown or malformed query", () => {
    for (const path of [
      "/calendar?view=evil",
      "/calendar?next=//evil.com",
      "/calendar?view=week&view=day",
      "/board?x=1",
      "/board?day",
      "/calendar?day=2026-12-1",
      "/calendar?day=2026-12-01=2",
      "/shower?shower=abc",
      "/calendar?__proto__=1",
      "/calendar?constructor=1",
      "/join/ABCD2F?next=//evil.com",
    ]) {
      expect(next(path), path).toBe(FALLBACK);
    }
  });

  it("refuses every way of pointing at another site or hiding one", () => {
    const attempts = [
      "//evil.com",
      "/\\evil.com",
      "/\t/evil.com",
      "https://evil.com",
      "http:/evil.com",
      "/board//evil.com",
      "/board/../../evil",
      "/board%2F%2Fevil.com",
      "/%2Fevil.com",
      "/board@evil.com",
      "/@evil.com",
      "/board\\",
      "/board\u0000",
      "/board\n",
      "javascript:alert(1)",
      "/board#x",
      "/board?day=2026-12-01%0d%0a",
      " /board",
      "/board ",
      "/join/ABC%2F%2Fevil.com",
      "/join/../../evil",
      "/" + "a".repeat(499),
      "/board?day=" + "1".repeat(500),
    ];
    for (const attempt of attempts) expect(next(attempt), JSON.stringify(attempt)).toBe(FALLBACK);
  });

  it("refuses things that are not text", () => {
    for (const value of [undefined, null, ["/join/ABCD2F"], ["/board"], 5, {}, true]) expect(next(value)).toBe(FALLBACK);
  });
});

describe("isAppPath", () => {
  it("knows the app's screens and nothing else", () => {
    expect(isAppPath("/board")).toBe(true);
    expect(isAppPath(`/dinner/${UUID}`)).toBe(true);
    expect(isAppPath("/people/abc123")).toBe(true);
    expect(isAppPath("/admin")).toBe(false);
    expect(isAppPath("/board/")).toBe(false);
    expect(isAppPath("/join/ABCD2F")).toBe(false);
  });
});

describe("signInPathFor", () => {
  it("is the plain sign-in screen without an address", () => {
    expect(signInPathFor(null)).toBe("/sign-in");
    expect(signInPathFor(undefined)).toBe("/sign-in");
    expect(signInPathFor("")).toBe("/sign-in");
  });

  it("carries a screen along", () => {
    expect(signInPathFor("/board")).toBe("/sign-in?next=%2Fboard");
    expect(signInPathFor("/join/ABCD2F")).toBe("/sign-in?next=%2Fjoin%2FABCD2F");
  });

  it("does not carry Home, since signing in leads there anyway", () => {
    expect(signInPathFor("/home")).toBe("/sign-in");
  });

  it("keeps the path only when the query is not acceptable", () => {
    expect(signInPathFor("/calendar?view=week&_rsc=abc")).toBe("/sign-in?next=%2Fcalendar");
  });

  it("keeps an acceptable query", () => {
    expect(signInPathFor("/calendar?view=week")).toBe("/sign-in?next=%2Fcalendar%3Fview%3Dweek");
  });

  it("drops an address that points elsewhere", () => {
    expect(signInPathFor("//evil.com")).toBe("/sign-in");
    expect(signInPathFor("https://evil.com")).toBe("/sign-in");
  });
});
