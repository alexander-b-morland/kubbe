"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { Refusal } from "@/lib/booking/rules";
import { bookSlot, cancelBooking, findBookingResource, findResourceById } from "@/lib/booking/service";
import { requireExtraOfKind } from "@/lib/extras-guard";

export type BookingActionResult = { error?: string };

const refusalMessage: Record<Refusal | "not-found", string> = {
  taken: "Someone just took that slot. Pick another one.",
  "back-to-back": "That's straight before or after a slot you have. Leave a gap so others get a turn.",
  "daily-limit": "You've used all your slots for that day. Cancel one to take this.",
  "own-overlap": "You already have one at that time. Cancel it to take this instead.",
  over: "That slot is over. Pick a later one.",
  "too-far-ahead": "That day isn't open for booking yet. Pick an earlier day.",
  "not-a-slot": "The slot times just changed. Pick from the updated list.",
  "not-found": "That can't be booked any more. An admin may have switched it off.",
};

const resourceIdSchema = z.uuid();
const startsAtSchema = z.iso.datetime();
const bookingIdSchema = z.uuid();

function refresh() {
  revalidatePath("/shower");
  revalidatePath("/laundry");
  revalidatePath("/home");
  revalidatePath("/calendar");
}

/**
 * Book one slot of a resource. Bind the resource id on the server: `bookResource.bind(null, id)`.
 *
 * This one action serves Shower and Laundry, and a request can be posted to either
 * address whatever it carries. So the area is worked out here, from the kind of the
 * resource as the database has it: a shower needs Shower switched on, a washing
 * machine or a dryer needs Laundry. A household that has switched the area off is sent
 * Home, like every other area's actions; a resource that is switched off cannot be booked.
 */
export async function bookResource(resourceId: string, startsAt: string): Promise<BookingActionResult> {
  // The household comes from the session. The resource is looked up inside it,
  // so an id from another household finds nothing. Only a switched-on one is found.
  const id = resourceIdSchema.safeParse(resourceId);
  const start = startsAtSchema.safeParse(startsAt);
  const { user, household, found } = await requireExtraOfKind(async (householdId) =>
    id.success ? findResourceById(householdId, id.data) : null,
  );
  if (!found || !start.success) return { error: refusalMessage["not-found"] };

  const result = await bookSlot({
    userId: user.id,
    householdId: household.id,
    timeZone: household.timeZone,
    resource: found,
    startsAt: new Date(start.data),
  });
  refresh();
  return result.ok ? {} : { error: refusalMessage[result.reason] };
}

/** Cancel a booking of your own. Guarded like booking: the area comes from what was booked. */
export async function cancelResourceBooking(bookingId: string): Promise<BookingActionResult> {
  const parsed = bookingIdSchema.safeParse(bookingId);
  const { user, household, found } = await requireExtraOfKind(async (householdId) =>
    parsed.success ? findBookingResource(householdId, parsed.data) : null,
  );
  // Something switched off is not shown anywhere, and is not changed from outside either.
  if (found && !found.enabled) return { error: "That has been switched off, so there is nothing to cancel." };
  const result =
    parsed.success && found ? await cancelBooking({ userId: user.id, householdId: household.id, bookingId: parsed.data }) : { ok: false };
  refresh();
  return result.ok ? {} : { error: "That slot has ended, so there's nothing to cancel." };
}
