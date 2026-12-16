"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { areaSchema } from "@/lib/cleaning/schema";
import { problemIn } from "@/lib/validation";
import {
  createArea,
  deleteArea,
  giveBack,
  markDone,
  MAX_AREAS,
  redealTurns,
  takeOver,
  undoDone,
  updateArea,
} from "@/lib/cleaning/service";
import type { FormState } from "@/lib/form-state";
import { requireExtra } from "@/lib/extras-guard";
import { dayInZone, daysBetween, isDay } from "@/lib/time";

export type CleaningState = (FormState & { saved?: boolean; message?: string }) | undefined;

const adminsOnly = "Only an admin can change the rooms and chores. Ask one of them.";
const gone = "That has been removed.";
const sameName = (name: string) => `There is already one called ${name}. Give this one another name.`;
const stale = "That turn has ended. The list now shows the current one.";

const idSchema = z.uuid();
const periodSchema = z.number().int().min(0);

function refresh() {
  revalidatePath("/cleaning");
  revalidatePath("/home");
}

async function context() {
  const found = await requireExtra("cleaning");
  return { ...found, today: dayInZone(new Date(), found.household.timeZone) };
}

export async function addAreaAction(_previous: CleaningState, form: FormData): Promise<CleaningState> {
  const { household, membership, today } = await context();
  if (membership.role !== "admin") return { error: adminsOnly };
  const parsed = areaSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: problemIn(parsed.error), values: { name: String(form.get("name") ?? "") } };
  // Starting today unless another day is picked: up to two weeks back, so a rota already
  // running on paper can carry on, and up to two months ahead.
  const picked = String(form.get("startDay") ?? "");
  const startDay = picked === "" ? today : picked;
  const offset = isDay(startDay) ? daysBetween(today, startDay) : Number.NaN;
  if (!(offset >= -14 && offset <= 62)) {
    return { error: "Pick a start day between two weeks ago and two months from now.", values: { name: String(form.get("name") ?? "") } };
  }
  const created = await createArea(household.id, parsed.data, startDay);
  if (created === "full") return { error: `A household can have ${MAX_AREAS} rooms and chores. Remove one to add another.` };
  if (created === "duplicate") return { error: sameName(parsed.data.name), values: { name: parsed.data.name } };
  refresh();
  return { saved: true };
}

export async function updateAreaAction(areaId: string, _previous: CleaningState, form: FormData): Promise<CleaningState> {
  const { household, membership, today } = await context();
  if (membership.role !== "admin") return { error: adminsOnly };
  const parsed = areaSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: problemIn(parsed.error) };
  const picked = String(form.get("startDay") ?? "");
  const offset = isDay(picked) ? daysBetween(today, picked) : Number.NaN;
  if (picked !== "" && !(offset >= -62 && offset <= 62)) return { error: "Pick a start day within two months of today." };
  const updated = idSchema.safeParse(areaId).success ? await updateArea(household.id, areaId, parsed.data, today, picked === "" ? undefined : picked) : "gone";
  if (updated === "gone") return { error: gone };
  if (updated === "duplicate") return { error: sameName(parsed.data.name) };
  refresh();
  return { saved: true };
}

export async function deleteAreaAction(areaId: string): Promise<CleaningState> {
  const { household, membership, today } = await context();
  if (membership.role !== "admin") return { error: adminsOnly };
  const removed = idSchema.safeParse(areaId).success && (await deleteArea(household.id, areaId, today));
  refresh();
  return removed ? { saved: true } : { error: "That was already removed." };
}

export async function redealTurnsAction(): Promise<CleaningState> {
  const { user, household, membership, today } = await context();
  if (membership.role !== "admin") return { error: adminsOnly };
  const changed = await redealTurns(household.id, today, user.id);
  refresh();
  return {
    saved: true,
    message:
      changed === 0
        ? "Nothing changed: this round already follows the rotation."
        : changed === 1
          ? "Dealt out again. 1 turn changed hands."
          : `Dealt out again. ${changed} turns changed hands.`,
  };
}

type TurnChange = typeof markDone;

const refusals: Record<Exclude<Awaited<ReturnType<TurnChange>>, "ok">, string> = {
  gone,
  stale,
  "not-started": "That has not started yet. There is nothing to do until its first turn begins.",
  "not-yours": "That turn is someone else's. Press \"I'll take it\" first if you are doing it for them.",
  "already-done": "That turn is already done.",
  "not-allowed": "Only whoever marked it done, whoever's turn it is, or an admin can undo that.",
};

/**
 * The four things a person can do to a turn all look the same from here. The period
 * comes from the screen the person pressed on: if a new period has started since that
 * screen was drawn, nothing is changed and they are told. Who may do what is decided in
 * the service, from what the database holds (see turnRefusal).
 */
async function changeTurn(change: TurnChange, areaId: string, period: number): Promise<CleaningState> {
  const { user, household, membership, today } = await context();
  const valid = idSchema.safeParse(areaId).success && periodSchema.safeParse(period).success;
  const result = valid
    ? await change({ householdId: household.id, userId: user.id, isAdmin: membership.role === "admin", areaId, today, period })
    : "gone";
  refresh();
  if (result === "ok") return { saved: true };
  return { error: refusals[result] };
}

export const markDoneAction = async (areaId: string, period: number) => changeTurn(markDone, areaId, period);
export const undoDoneAction = async (areaId: string, period: number) => changeTurn(undoDone, areaId, period);
export const takeOverAction = async (areaId: string, period: number) => changeTurn(takeOver, areaId, period);
export const giveBackAction = async (areaId: string, period: number) => changeTurn(giveBack, areaId, period);
