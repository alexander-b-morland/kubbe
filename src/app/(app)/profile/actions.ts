"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AVATAR_NAMES } from "@/components/avatar/avatars";
import { auth } from "@/lib/auth";
import type { FormState } from "@/lib/form-state";
import { pickKey, PICKS, QUESTIONS, saveProfile } from "@/lib/profile";
import { requireHousehold } from "@/lib/session";
import { setMemberColour } from "@/lib/settings";
import { cleanText, line } from "@/lib/text";
import { problemIn } from "@/lib/validation";

export type ProfileState = (FormState & { saved?: boolean }) | undefined;

const schema = z.object({
  name: line("Enter your name.").pipe(z.string().min(1, "Enter your name.").max(60, "Keep your name under 60 characters.")),
  avatar: z.enum(AVATAR_NAMES as [string, ...string[]], "Pick one of the avatars shown."),
  colour: z.string(),
  bio: line().pipe(z.string().max(160, "Keep your bio under 160 characters.")),
  allergies: line().pipe(z.string().max(120, "Keep your allergies under 120 characters.")),
  avoids: line().pipe(z.string().max(120, "Keep what you don't eat under 120 characters.")),
});

export async function saveProfileAction(_previous: ProfileState, form: FormData): Promise<ProfileState> {
  const { user, household } = await requireHousehold();
  const parsed = schema.safeParse({
    name: form.get("name"),
    avatar: form.get("avatar"),
    colour: form.get("colour") ?? "",
    bio: form.get("bio") ?? "",
    allergies: form.get("allergies") ?? "",
    avoids: form.get("avoids") ?? "",
  });
  if (!parsed.success) return { error: problemIn(parsed.error) };

  const answers: Record<string, string> = {};
  for (const question of QUESTIONS) {
    const answer = cleanText(form.get(`answer-${question.key}`));
    if (answer.length > 80) return { error: "Keep each answer under 80 characters." };
    answers[question.key] = answer;
  }
  for (const pick of PICKS) {
    const side = String(form.get(pickKey(pick.key)) ?? "");
    if (side === "a" || side === "b") answers[pickKey(pick.key)] = side;
  }

  // Everything is checked before anything is saved: a refused save changes nothing. The
  // colour is the one part that can still be refused here (a roommate may hold it), so it
  // goes first, and the name and the rest follow only once it is in.
  const coloured = parsed.data.colour ? await setMemberColour(household.id, user.id, parsed.data.colour) : "ok";
  if (coloured === "unknown") return { error: "Pick one of the colours shown." };
  if (coloured === "taken") return { error: "A roommate already has that colour. Pick one that is free, so you can be told apart." };
  // The name lives on the account, so it goes through the auth library.
  if (parsed.data.name !== user.name) {
    await auth.api.updateUser({ body: { name: parsed.data.name }, headers: await headers() });
  }
  await saveProfile(user.id, {
    avatar: parsed.data.avatar as (typeof AVATAR_NAMES)[number],
    bio: parsed.data.bio,
    allergies: parsed.data.allergies,
    avoids: parsed.data.avoids,
    answers,
  });
  revalidatePath("/", "layout");
  return { saved: true };
}
