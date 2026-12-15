import { m } from "@/lib/i18n";

// What a form is told when a schema refuses its input.

/** Said when a schema has no sentence of its own for what went wrong. */
export const NOT_UNDERSTOOD = m("That didn't look right. Check what you entered and try again.");

// How the validator words a problem nobody wrote a message for: "Invalid input: expected
// number, received NaN", "Too small: expected number to be >=1", "Unrecognized key".
const raw = /^(Invalid\b|Too (small|big)\b|Unrecognized\b|Expected\b|Required$)/;

/**
 * The sentence to show for a failed parse: the first problem's own message when someone
 * wrote one, and a plain sentence otherwise. The validator's own wording never reaches
 * a reader, whatever a forged request sends.
 */
export function problemIn(error: { issues: readonly { message: string }[] }): string {
  const message = error.issues[0]?.message?.trim() ?? "";
  return message === "" || raw.test(message) ? NOT_UNDERSTOOD : message;
}
