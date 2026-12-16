import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cleanText, isBlank, line } from "./text";

describe("cleanText", () => {
  it("trims, and turns runs of white space into one space for a line", () => {
    expect(cleanText("  Oat   milk \n ")).toBe("Oat milk");
    expect(cleanText("a\n\tb")).toBe("a b");
  });

  it("keeps line breaks for lines", () => {
    expect(cleanText("  one\n\ntwo  ", "lines")).toBe("one\n\ntwo");
    expect(cleanText("one\r\ntwo", "lines")).toBe("one\ntwo");
  });

  it("turns text with nothing visible in it into nothing", () => {
    for (const text of [" \n\t ", "​", "​ ​", "⁠", "﻿", "­", "‍", "‍‍", "️", "️︎", "​⁠﻿­"]) {
      expect(cleanText(text), JSON.stringify(text)).toBe("");
      expect(cleanText(text, "lines"), JSON.stringify(text)).toBe("");
    }
  });

  it("takes direction controls out of the middle of a text", () => {
    expect(cleanText("Kari‮gnp.exe")).toBe("Karignp.exe");
    for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(cleanText(`a${String.fromCodePoint(code)}b`)).toBe("ab");
    }
  });

  it("keeps a family emoji byte for byte", () => {
    const family = "👨‍👩‍👧";
    expect(cleanText(family)).toBe(family);
    expect(cleanText(`Us ${family}`)).toBe(`Us ${family}`);
  });

  it("keeps the variation selector of a red heart, and flags", () => {
    expect(cleanText("❤️")).toBe("❤️");
    expect(cleanText("🇳🇴")).toBe("🇳🇴");
  });

  it("keeps letters from every script", () => {
    expect(cleanText("台所の掃除")).toBe("台所の掃除");
    expect(cleanText("æøå ÆØÅ")).toBe("æøå ÆØÅ");
  });

  it("keeps right-to-left letters, and takes out only the controls", () => {
    expect(cleanText("مرحبا بالعالم")).toBe("مرحبا بالعالم");
    expect(cleanText("שלום עולם")).toBe("שלום עולם");
    expect(cleanText("مرحبا‮ بالعالم")).toBe("مرحبا بالعالم");
  });

  it("removes control characters", () => {
    expect(cleanText("a\u0000b\u0007c")).toBe("abc");
  });

  it("gives nothing for what is not text", () => {
    for (const value of [undefined, null, 5, {}, ["a"], true]) expect(cleanText(value)).toBe("");
  });
});

describe("isBlank", () => {
  it("is true for text a reader cannot see", () => {
    expect(isBlank("")).toBe(true);
    expect(isBlank(" ​⁠﻿ ")).toBe(true);
  });

  it("is false for anything visible", () => {
    expect(isBlank("a")).toBe(false);
    expect(isBlank("👨‍👩")).toBe(false);
  });
});

describe("line", () => {
  const name = z.object({ name: line().pipe(z.string().min(1, "Give it a name.")) });

  it("refuses a name made only of invisible characters", () => {
    const result = name.safeParse({ name: "​⁠ ﻿" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toBe("Give it a name.");
  });

  it("hands on the cleaned text", () => {
    expect(name.parse({ name: "  Kari‮  Nordmann " })).toEqual({ name: "Kari Nordmann" });
  });
});
