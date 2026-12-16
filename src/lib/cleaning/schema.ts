import { z } from "zod";
import { m } from "@/lib/i18n";
import { line } from "@/lib/text";

// What a room or chore must look like to be saved, and the ones offered to start from.
// Pure, so the Cleaning screen, the first-time setup and the browser share it.

export const INTERVALS = [1, 2, 3, 7, 14, 21, 28] as const;
export const ESTIMATES = [5, 10, 15, 20, 30, 45, 60, 90] as const;
export const MAX_AREAS = 20;

export const areaSchema = z.object({
  name: line("Give it a name.").pipe(z.string().min(1, "Give it a name.").max(30, "Keep the name under 30 characters.")),
  intervalDays: z.coerce.number("Pick how often from the list.").refine((value) => (INTERVALS as readonly number[]).includes(value), "Pick how often from the list."),
  estimateMinutes: z.coerce.number("Pick a time from the list.").refine((value) => (ESTIMATES as readonly number[]).includes(value), "Pick a time from the list."),
});

// Rooms and everyday chores, each with a rhythm that usually fits.
export const SUGGESTED_AREAS = [
  { name: m("Bathroom"), days: 7, minutes: 30 },
  { name: m("Kitchen"), days: 7, minutes: 30 },
  { name: m("Living room"), days: 7, minutes: 20 },
  { name: m("Hallway"), days: 14, minutes: 15 },
  { name: m("Empty the dishwasher"), days: 1, minutes: 5 },
  { name: m("Take out the trash"), days: 3, minutes: 5 },
  { name: m("Recycling"), days: 14, minutes: 15 },
  { name: m("Water the plants"), days: 7, minutes: 10 },
] as const;
