"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireExtra } from "@/lib/extras-guard";
import type { FormState } from "@/lib/form-state";
import { addHappening, MAX_UPCOMING, removeHappening, setReply, updateHappening } from "@/lib/happenings";
import { cleanText } from "@/lib/text";
import { instantInZone, isDay } from "@/lib/time";

export type HappeningState = (FormState & { saved?: boolean }) | undefined;

function refresh() {
  revalidatePath("/happenings");
  revalidatePath("/home");
  revalidatePath("/calendar");
}

/** Read a happening out of its form. A string is what is wrong with it. */
function readHappening(form: FormData, timeZone: string) {
  const values = {
    title: cleanText(form.get("title")),
    day: String(form.get("day") ?? ""),
    time: String(form.get("time") ?? ""),
    place: cleanText(form.get("place")),
    details: cleanText(form.get("details"), "lines"),
  };
  const problem = (error: string) => ({ error, values });
  if (!values.title) return problem("Say what the plan is.");
  if (values.title.length > 60) return problem("Keep the title under 60 characters.");
  if (!isDay(values.day)) return problem("Pick a day.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(values.time)) return problem("Pick a time.");
  if (values.place.length > 60) return problem("Keep the place under 60 characters.");
  if (values.details.length > 300) return problem(`That is ${values.details.length - 300} characters too long. Shorten "Anything else" to save it.`);

  const [hours, minutes] = values.time.split(":").map(Number);
  const startsAt = instantInZone(values.day, hours * 60 + minutes, timeZone);
  const now = Date.now();
  if (startsAt.getTime() < now - 3_600_000) return problem("That time has passed. Pick a later one.");
  if (startsAt.getTime() > now + 366 * 86_400_000) return problem("That is more than a year away. Pick something sooner.");
  return { input: { title: values.title, startsAt, place: values.place, details: values.details }, values };
}

export async function addHappeningAction(_previous: HappeningState, form: FormData): Promise<HappeningState> {
  const { user, household } = await requireExtra("happenings");
  const read = readHappening(form, household.timeZone);
  if ("error" in read) return read;
  const result = await addHappening(household.id, user.id, read.input);
  if (result === "full") return { error: `There are already ${MAX_UPCOMING} things planned. Call some off first.`, values: read.values };
  refresh();
  return { saved: true };
}

/** Change the time, place or wording of a happening. Everyone's answers stay as they are. */
export async function updateHappeningAction(happeningId: string, _previous: HappeningState, form: FormData): Promise<HappeningState> {
  const { user, household, membership } = await requireExtra("happenings");
  if (!z.uuid().safeParse(happeningId).success) return { error: "That has been called off." };
  const read = readHappening(form, household.timeZone);
  if ("error" in read) return read;
  const result = await updateHappening(household.id, user.id, happeningId, membership.role === "admin", read.input);
  if (result === "gone") return { error: "That has been called off." };
  if (result === "not-yours") return { error: "That is not yours to change. Ask whoever suggested it, or an admin.", values: read.values };
  refresh();
  return { saved: true };
}

export async function replyAction(happeningId: string, going: boolean): Promise<HappeningState> {
  const { user, household } = await requireExtra("happenings");
  const ok = z.uuid().safeParse(happeningId).success && (await setReply(household.id, user.id, happeningId, going === true));
  refresh();
  return ok ? { saved: true } : { error: "That has been called off." };
}

export async function removeHappeningAction(happeningId: string): Promise<HappeningState> {
  const { user, household, membership } = await requireExtra("happenings");
  const result = z.uuid().safeParse(happeningId).success ? await removeHappening(household.id, user.id, happeningId, membership.role === "admin") : "gone";
  if (result === "not-yours") return { error: "That is not yours to call off. Ask whoever suggested it, or an admin." };
  refresh();
  return result === "gone" ? { error: "That has already been called off." } : { saved: true };
}
