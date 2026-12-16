import { z } from "zod";
import { line } from "@/lib/text";

// What a shower, a machine and a household's name must look like to be saved. Pure, so
// the Household screens, the first-time setup and the browser all check with the same
// rules. The database work is in settings.ts.

export const SLOT_LENGTHS = [10, 15, 20, 30, 45, 60, 90, 120, 180] as const;

export const MAX_PER_KIND = 6;

export const householdNameSchema = line("Give your household a name.").pipe(
  z.string().min(1, "Give your household a name.").max(40, "Keep the name under 40 characters."),
);

/** "06:00" as minutes after midnight. */
export const clock = z
  .string("Enter times as hours and minutes, like 06:00.")
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Enter times as hours and minutes, like 06:00.")
  .transform((value) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 60 + minutes;
  });

export const kindSchema = z.enum(["shower", "washer", "dryer"]);

export const resourceSchema = z
  .object({
    name: line("Give it a name.").pipe(z.string().min(1, "Give it a name.").max(30, "Keep the name under 30 characters.")),
    enabled: z.boolean(),
    slotMinutes: z.coerce.number("Pick a slot length from the list.").refine((value) => (SLOT_LENGTHS as readonly number[]).includes(value), "Pick a slot length from the list."),
    opensAt: clock,
    closesAt: clock,
    bookAheadDays: z.coerce
      .number("Enter how many days ahead as a whole number, from 0 to 30.")
      .int("Enter how many days ahead as a whole number, from 0 to 30.")
      .min(0, "Days ahead can't be negative.")
      .max(30, "Allow booking at most 30 days ahead."),
  })
  .refine((value) => value.closesAt > value.opensAt, "Closing time must be after opening time.")
  .refine((value) => value.closesAt - value.opensAt >= value.slotMinutes, "The opening hours are shorter than one slot.");

export const kindRuleSchema = z.object({
  maxPerDay: z.coerce
    .number("Enter slots a day as a whole number, from 1 to 12.")
    .int("Enter slots a day as a whole number, from 1 to 12.")
    .min(1, "Allow at least 1 slot a day.")
    .max(12, "Allow at most 12 slots a day."),
  allowBackToBack: z.boolean(),
});
