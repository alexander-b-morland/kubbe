"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { markSeen, MAX_NOTICES } from "@/lib/notices";
import { requireHousehold } from "@/lib/session";

const idsSchema = z.array(z.uuid()).min(1).max(MAX_NOTICES);

// The number on the Home tab lives in the layout, so every screen is drawn again.
const refresh = () => revalidatePath("/", "layout");

/**
 * "Got it": the notices that were on screen have been seen. The ids come from the
 * screen, so one that arrived a moment later is not swept away unread. Only the
 * caller's own notices in their own household are touched, whatever ids are sent.
 */
export async function noticesSeenAction(ids: string[]): Promise<{ error?: string; saved?: boolean }> {
  const { user, household } = await requireHousehold();
  const parsed = idsSchema.safeParse(ids);
  if (!parsed.success) return { error: "That could not be saved. Reload the page and try again." };
  await markSeen(household.id, user.id, parsed.data);
  refresh();
  return { saved: true };
}

/**
 * "Got it" on the full list: everything up to the newest one that was on screen has been
 * seen. The moment comes from the screen for the same reason the ids do above.
 */
export async function allNoticesSeenAction(upTo: string): Promise<{ error?: string; saved?: boolean }> {
  const { user, household } = await requireHousehold();
  const parsed = z.iso.datetime().safeParse(upTo);
  if (!parsed.success) return { error: "That could not be saved. Reload the page and try again." };
  await markSeen(household.id, user.id, undefined, new Date(parsed.data));
  refresh();
  return { saved: true };
}
