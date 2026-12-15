import { describe, expect, it } from "vitest";
import { z } from "zod";
import { nb } from "@/lib/i18n/nb";
import { NOT_UNDERSTOOD, problemIn } from "./validation";

const problem = (schema: z.ZodType, value: unknown) => {
  const parsed = schema.safeParse(value);
  return parsed.success ? null : problemIn(parsed.error);
};

describe("what a form is told when its input is refused", () => {
  it("passes on a sentence someone wrote", () => {
    expect(problem(z.coerce.number().min(1, "Allow at least 1 slot a day."), "0")).toBe("Allow at least 1 slot a day.");
    expect(problem(z.coerce.number("Enter a whole number."), "abc")).toBe("Enter a whole number.");
  });

  it("never passes on the validator's own wording", () => {
    const raw = [
      problem(z.coerce.number(), "abc"), // Invalid input: expected number, received NaN
      problem(z.coerce.number().int(), "1.5"), // Invalid input: expected int, received number
      problem(z.string(), null), // Invalid input: expected string, received null
      problem(z.number().min(1), 0), // Too small: expected number to be >=1
      problem(z.string().max(2), "abc"), // Too big: expected string to have <=2 characters
      problem(z.enum(["a", "b"]), "c"), // Invalid option: expected one of "a"|"b"
      problem(z.uuid(), "x"), // Invalid UUID
      problem(z.strictObject({}), { extra: 1 }), // Unrecognized key: "extra"
    ];
    expect(raw).toEqual(raw.map(() => NOT_UNDERSTOOD));
  });

  it("has an answer when there is no message at all", () => {
    expect(problemIn({ issues: [] })).toBe(NOT_UNDERSTOOD);
    expect(problemIn({ issues: [{ message: "" }] })).toBe(NOT_UNDERSTOOD);
  });

  it("can be said in Norwegian", () => {
    expect(nb[NOT_UNDERSTOOD]).toBeTruthy();
  });
});
