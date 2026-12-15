"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { markSeen, MAX_NOTICES } from "@/lib/notices";
import { requireHousehold } from "@/lib/session";

const idsSchema = z.array(z.uuid()).min(1).max(MAX_NOTICES);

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
  revalidatePath("/home");
  return { saved: true };
}
