import { z } from "zod";

// Text that people type and the app keeps: names, notes, dishes, rooms. Everything
// stored goes through cleanText first, so nothing that cannot be seen is saved as if it
// were something, and nothing typed can turn the reading direction of the text around it.

// Direction overrides, embeddings and isolates. They change how the text *after* them is
// laid out, which is how a name can be made to read as another. Right-to-left letters
// themselves (Arabic, Hebrew) need none of these and are kept.
const DIRECTION_CONTROLS = /[‪-‮⁦-⁩]/g;

// Control characters other than tab and new line.
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// Characters that leave no mark of their own: white space, soft hyphen, zero-width
// space and joiners, word joiner, direction marks, fillers, variation selectors, tags.
// Some of them matter inside text (a zero-width joiner holds a family emoji together, a
// variation selector makes a heart red), so they are kept where they stand. But a text
// made of nothing else is empty.
const INVISIBLE = /[\s­͏؜ᅟᅠ឴឵᠋-᠏​-‏⁠-⁤⁪-⁯⠀ㅤ︀-️﻿ﾠ\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

// What is cut from the two ends: white space and the characters that are only ever
// padding there. Joiners and variation selectors are not on this list: one at the end
// belongs to the emoji before it.
const EDGE = "[\\s\\u00AD\\u200B\\u2060\\uFEFF]";
const EDGES = new RegExp(`^${EDGE}+|${EDGE}+$`, "g");

/** True when a text has nothing in it that a reader could see. */
export function isBlank(text: string): boolean {
  return text.replace(INVISIBLE, "") === "";
}

/**
 * A typed text as it is stored. Direction controls and control characters are taken
 * out, the ends are trimmed, and a text with nothing visible in it becomes "".
 *
 * "line" (names, titles, items) also turns every run of white space into one space.
 * "lines" (a note, a happening's details) keeps its line breaks.
 *
 * Anything that is not text is "".
 */
export function cleanText(value: unknown, shape: "line" | "lines" = "line"): string {
  if (typeof value !== "string") return "";
  let text = value.normalize("NFC").replace(DIRECTION_CONTROLS, "").replace(CONTROLS, "");
  text = shape === "line" ? text.replace(/\s+/g, " ") : text.replace(/\r\n?/g, "\n");
  text = text.replace(EDGES, "");
  return isBlank(text) ? "" : text;
}

/** A schema's text field, cleaned before it is checked: `line().min(1, "Give it a name.")`. */
export const line = (message?: string) => z.preprocess((value) => (typeof value === "string" ? cleanText(value) : value), z.string(message));
