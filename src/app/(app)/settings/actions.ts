"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { EXTRA_KEYS } from "@/lib/extras";
import type { FormState } from "@/lib/form-state";
import { whose } from "@/lib/booking/changes";
import { describeSlotLength } from "@/lib/booking/status";
import type { Translate } from "@/lib/i18n";
import { getT } from "@/lib/i18n/server";
import { requireHousehold } from "@/lib/session";
import { problemIn } from "@/lib/validation";
import {
  addResource,
  MAX_PER_KIND,
  removeMember,
  removeResource,
  renameHousehold,
  replaceJoinCode,
  setExtras,
  setKindRule,
  setMemberRole,
  setTimeZone,
  SLOT_LENGTHS,
  updateResource,
} from "@/lib/settings";

/**
 * A question to answer before a change is saved, because it cancels or moves bookings.
 * Saying yes sends `values` again with `mark` as "agreed"; the change then goes through
 * only if it still does exactly what the question said.
 */
export type ConfirmChange = { message: string; button: string; mark: string; values: Record<string, string> };

export type SettingsState = (FormState & { saved?: boolean; message?: string; confirm?: ConfirmChange }) | undefined;

const adminsOnly = "Only an admin can change this. Ask one of them.";
const notHere = "That person isn't in the household any more.";

// Arguments bound into an action on the server still arrive from the browser, so check them.
const memberIdSchema = z.string().min(1).max(64);
const roleSchema = z.enum(["admin", "member"]);

function refreshAll() {
  revalidatePath("/", "layout");
}

const clock = z
  .string("Enter times as hours and minutes, like 06:00.")
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Enter times as hours and minutes, like 06:00.")
  .transform((value) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours * 60 + minutes;
  });

const kindSchema = z.enum(["shower", "washer", "dryer"]);

const resourceSchema = z
  .object({
    name: z.string("Give it a name.").trim().min(1, "Give it a name.").max(30, "Keep the name under 30 characters."),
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

const kindRuleSchema = z.object({
  maxPerDay: z.coerce
    .number("Enter slots a day as a whole number, from 1 to 12.")
    .int("Enter slots a day as a whole number, from 1 to 12.")
    .min(1, "Allow at least 1 slot a day.")
    .max(12, "Allow at most 12 slots a day."),
  allowBackToBack: z.boolean(),
});

// What a form sent, kept so that the question "this cancels 3 bookings, go on?" can send
// the same again. Only these fields, and only as text.
const RESOURCE_FIELDS = ["name", "enabled", "slotMinutes", "opensAt", "closesAt", "bookAheadDays"] as const;
function sent(form: FormData, fields: readonly string[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    const value = form.get(field);
    if (typeof value === "string") values[field] = value.slice(0, 100);
  }
  return values;
}
const agreedTo = (form: FormData) => {
  const mark = form.get("agreed");
  return typeof mark === "string" && /^[0-9a-f]{16}$/.test(mark) ? mark : undefined;
};

/** "Saved. 2 bookings were cancelled.", for a change whose effect is not on this screen. */
function savedWith(cancelled: number, t: Translate): string | undefined {
  if (cancelled === 0) return undefined;
  return cancelled === 1 ? t("Saved. 1 booking was cancelled.") : t`Saved. ${cancelled} bookings were cancelled.`;
}

export async function updateResourceAction(resourceId: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };

  const parsed = resourceSchema.safeParse({
    name: form.get("name"),
    enabled: form.get("enabled") === "on",
    slotMinutes: form.get("slotMinutes"),
    opensAt: form.get("opensAt"),
    closesAt: form.get("closesAt"),
    bookAheadDays: form.get("bookAheadDays"),
  });
  if (!parsed.success) return { error: problemIn(parsed.error) };
  const result = z.uuid().safeParse(resourceId).success
    ? await updateResource(household.id, resourceId, parsed.data, agreedTo(form))
    : ({ status: "gone" } as const);
  if (result.status === "gone") return { error: "That no longer exists. Reload and try again." };

  const t = await getT();
  const count = result.cancelled.length;
  if (result.status === "ask") {
    // Several sentences joined, so they are worded here, in the reader's language.
    const name = parsed.data.name;
    const one = result.cancelled[0].name;
    const who = whose(result.cancelled);
    const length = describeSlotLength(parsed.data.slotMinutes, t);
    const what =
      result.reason === "off"
        ? count === 1
          ? t`Switching off ${name} cancels 1 upcoming booking (${one}).`
          : t`Switching off ${name} cancels ${count} upcoming bookings (${who}).`
        : result.reason === "length"
          ? count === 1
            ? t`Changing ${name} to ${length} slots cancels 1 upcoming booking (${one}).`
            : t`Changing ${name} to ${length} slots cancels ${count} upcoming bookings (${who}).`
          : count === 1
            ? t`The new hours for ${name} cancel 1 upcoming booking (${one}).`
            : t`The new hours for ${name} cancel ${count} upcoming bookings (${who}).`;
    return {
      confirm: {
        message: `${what} ${result.reason === "off" ? "" : `${t("Bookings that still fit stay.")} `}${t("Bookings that have started are left alone.")}`,
        button: count === 1 ? t("Save and cancel 1 booking") : t`Save and cancel ${count} bookings`,
        mark: result.mark,
        values: sent(form, RESOURCE_FIELDS),
      },
    };
  }
  refreshAll();
  return { saved: true, message: savedWith(count, t) };
}

/** The daily cap and "two in a row": one rule for all showers, all washers or all dryers. */
export async function updateKindRuleAction(kind: "shower" | "washer" | "dryer", _previous: SettingsState, form: FormData): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const which = kindSchema.safeParse(kind);
  if (!which.success) return { error: "Pick a shower, a washing machine or a dryer." };
  const parsed = kindRuleSchema.safeParse({ maxPerDay: form.get("maxPerDay"), allowBackToBack: form.get("allowBackToBack") === "on" });
  if (!parsed.success) return { error: problemIn(parsed.error) };
  if (!(await setKindRule(household.id, which.data, parsed.data))) return { error: "That no longer exists. Reload and try again." };
  refreshAll();
  return { saved: true };
}

export async function addResourceAction(kind: "shower" | "washer" | "dryer"): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const parsed = kindSchema.safeParse(kind);
  if (!parsed.success) return { error: "Pick a shower, a washing machine or a dryer." };
  if ((await addResource(household.id, parsed.data)) === "full") {
    return { error: `A household can have ${MAX_PER_KIND} of each. Remove one to add another.` };
  }
  refreshAll();
  return { saved: true };
}

/**
 * Remove a shower or machine. `expected` is how many bookings not yet over the question
 * on screen said would go with it: with another number now, nothing is removed.
 */
export async function removeResourceAction(resourceId: string, expected: number): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const count = z.number().int().min(0).max(100_000).safeParse(expected);
  const result =
    z.uuid().safeParse(resourceId).success && count.success
      ? await removeResource(household.id, resourceId, count.data)
      : ({ status: "gone" } as const);
  if (result.status === "last") return { error: "This is the only one of its kind. Switch it off instead." };
  refreshAll();
  if (result.status === "changed") return { error: "Its bookings changed while you were looking. Check the number and press again." };
  return { saved: true };
}

export async function renameHouseholdAction(_previous: SettingsState, form: FormData): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const parsed = z.string("Give your household a name.").trim().min(1, "Give your household a name.").max(40, "Keep the name under 40 characters.").safeParse(form.get("name"));
  if (!parsed.success) return { error: problemIn(parsed.error) };
  await renameHousehold(household.id, parsed.data);
  refreshAll();
  return { saved: true };
}

export async function replaceJoinCodeAction(): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  await replaceJoinCode(household.id);
  refreshAll();
  return { saved: true };
}

export async function setExtrasAction(_previous: SettingsState, form: FormData): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  await setExtras(household.id, EXTRA_KEYS.filter((key) => form.get(key) === "on"));
  refreshAll();
  return { saved: true };
}

export async function setTimeZoneAction(_previous: SettingsState, form: FormData): Promise<SettingsState> {
  const { household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const timeZone = String(form.get("timeZone") ?? "").slice(0, 100);
  const result = await setTimeZone(household.id, timeZone, agreedTo(form));
  if (result.status === "unknown") return { error: "Pick a time zone from the list." };

  const t = await getT();
  const lost = result.cancelled.length;
  if (result.status === "ask") {
    const zone = timeZone.replaceAll("_", " ");
    // Several sentences joined, so they are worded here, in the reader's language.
    const lines = [
      t`Change the time zone to ${zone}?`,
      result.kept === 0 ? null : result.kept === 1 ? t("1 upcoming booking keeps its time.") : t`${result.kept} upcoming bookings keep their times.`,
      result.happenings === 0 ? null : result.happenings === 1 ? t("1 upcoming happening keeps its time.") : t`${result.happenings} upcoming happenings keep their times.`,
      lost === 0
        ? null
        : lost === 1
          ? t`1 booking can't be kept and will be cancelled (${result.cancelled[0].name}).`
          : t`${lost} bookings can't be kept and will be cancelled (${whose(result.cancelled)}).`,
      t("What has started or is over is left as it is."),
    ];
    return {
      confirm: {
        message: lines.filter(Boolean).join(" "),
        button: t`Change to ${zone}`,
        mark: result.mark,
        values: sent(form, ["timeZone"]),
      },
    };
  }
  refreshAll();
  return { saved: true, message: savedWith(lost, t) };
}

export async function setRoleAction(userId: string, role: "admin" | "member"): Promise<SettingsState> {
  const { user, household, membership } = await requireHousehold();
  if (membership.role !== "admin") return { error: adminsOnly };
  const target = memberIdSchema.safeParse(userId);
  const wanted = roleSchema.safeParse(role);
  if (!target.success || !wanted.success) return { error: notHere };
  const result = await setMemberRole(household.id, target.data, wanted.data, user.id);
  if (!result.ok) {
    return { error: result.reason === "last-admin" ? "A household needs at least one admin. Make someone else admin first." : notHere };
  }
  refreshAll();
  return { saved: true };
}

export async function removeMemberAction(userId: string): Promise<SettingsState> {
  const { user, household, membership } = await requireHousehold();
  const target = memberIdSchema.safeParse(userId);
  if (!target.success) return { error: notHere };
  const leaving = target.data === user.id;
  if (!leaving && membership.role !== "admin") return { error: adminsOnly };
  // When an admin removes someone, the join code is replaced too: that person knows the old one.
  const result = await removeMember(household.id, target.data, { replaceCode: !leaving, tellThem: !leaving });
  if (!result.ok) {
    return { error: result.reason === "last-admin" ? "You're the only admin. Make someone else admin before you leave." : notHere };
  }
  refreshAll();
  if (leaving) redirect("/onboarding?left=1");
  return { saved: true };
}
