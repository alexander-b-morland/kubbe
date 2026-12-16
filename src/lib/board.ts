import { and, count, desc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { db, type Transaction } from "@/db";
import { membership, note, noteReaction, user } from "@/db/schema";
import { tell } from "@/lib/notices";

// The noticeboard. Callers have already established who is asking and which household
// they are in (see requireExtra).

export const MAX_NOTES = 200;
export const NOTE_LENGTH = 300;

/** Notes to show: everything open, plus what was ticked off in the last week. */
export async function listNotes(householdId: string, now: Date) {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const rows = await db
    .select()
    .from(note)
    .where(and(eq(note.householdId, householdId), or(isNull(note.doneAt), gte(note.doneAt, weekAgo))))
    .orderBy(desc(note.createdAt));
  const reactions = rows.length
    ? await db.select().from(noteReaction).where(inArray(noteReaction.noteId, rows.map((row) => row.id)))
    : [];
  // Open things first, newest first; what is done sinks to the bottom.
  return rows
    .map((row) => ({ ...row, likes: reactions.filter((reaction) => reaction.noteId === row.id).map((reaction) => reaction.userId) }))
    .sort((a, b) => Number(Boolean(a.doneAt)) - Number(Boolean(b.doneAt)));
}

/** Give a note a thumbs-up, or take it back. Only a note in the caller's household. */
export async function setReaction(householdId: string, userId: string, noteId: string, on: boolean): Promise<boolean> {
  const [found] = await db.select({ id: note.id }).from(note).where(and(eq(note.id, noteId), eq(note.householdId, householdId)));
  if (!found) return false;
  if (on) await db.insert(noteReaction).values({ noteId, userId }).onConflictDoNothing();
  else await db.delete(noteReaction).where(and(eq(noteReaction.noteId, noteId), eq(noteReaction.userId, userId)));
  return true;
}

async function isMember(householdId: string, userId: string) {
  const [found] = await db
    .select({ userId: membership.userId })
    .from(membership)
    .where(and(eq(membership.householdId, householdId), eq(membership.userId, userId)));
  return Boolean(found);
}

export async function addNote(
  householdId: string,
  authorId: string,
  input: { body: string; isTask: boolean; assigneeId: string | null },
): Promise<"ok" | "full" | "not-a-member"> {
  // To-dos ticked off more than a week ago are no longer shown anywhere, so they go.
  // Otherwise they would fill the board with notes nobody can see or take down.
  await db.delete(note).where(and(eq(note.householdId, householdId), lt(note.doneAt, new Date(Date.now() - 7 * 86_400_000))));
  const [existing] = await db.select({ notes: count() }).from(note).where(eq(note.householdId, householdId));
  if (existing.notes >= MAX_NOTES) return "full";
  // A to-do can only be given to someone who lives here.
  const assigneeId = input.isTask ? input.assigneeId : null;
  if (assigneeId && !(await isMember(householdId, assigneeId))) return "not-a-member";
  await db.insert(note).values({ householdId, authorId, body: input.body, isTask: input.isTask, assigneeId });
  return "ok";
}

/** Tick a to-do off, or untick it. Anyone in the household can. */
export async function setNoteDone(householdId: string, userId: string, noteId: string, done: boolean): Promise<boolean> {
  const changed = await db
    .update(note)
    .set(done ? { doneAt: new Date(), doneBy: userId } : { doneAt: null, doneBy: null })
    .where(and(eq(note.id, noteId), eq(note.householdId, householdId), eq(note.isTask, true)))
    .returning({ id: note.id });
  return changed.length > 0;
}

/** Take a note down. Its author can, and so can an admin. */
export async function removeNote(householdId: string, userId: string, noteId: string, isAdmin: boolean): Promise<"ok" | "gone" | "not-yours"> {
  const here = and(eq(note.id, noteId), eq(note.householdId, householdId));
  const removed = await db.delete(note).where(isAdmin ? here : and(here, eq(note.authorId, userId))).returning({ id: note.id });
  if (removed.length > 0) return "ok";
  const [still] = await db.select({ id: note.id }).from(note).where(here);
  return still ? "not-yours" : "gone";
}

/** To-dos on the board that are this person's to do: theirs by name, still open. */
export async function listMyTasks(householdId: string, userId: string) {
  return db
    .select({ id: note.id, body: note.body })
    .from(note)
    .where(and(eq(note.householdId, householdId), eq(note.isTask, true), eq(note.assigneeId, userId), isNull(note.doneAt)))
    .orderBy(desc(note.createdAt));
}

/**
 * When someone leaves, the open to-dos that were theirs become anyone's, and whoever
 * wrote each one is told, so a job does not quietly lose its owner.
 */
export async function releaseTasks(tx: Transaction, householdId: string, userId: string) {
  const released = await tx
    .update(note)
    .set({ assigneeId: null })
    .where(and(eq(note.householdId, householdId), eq(note.isTask, true), eq(note.assigneeId, userId), isNull(note.doneAt)))
    .returning({ id: note.id, authorId: note.authorId, body: note.body });
  if (released.length === 0) return;
  const [leaver] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId));
  const here = await tx.select({ userId: membership.userId }).from(membership).where(eq(membership.householdId, householdId));
  for (const task of released) {
    if (task.authorId === userId || !here.some((member) => member.userId === task.authorId)) continue;
    await tell(tx, {
      householdId,
      to: task.authorId,
      actorId: null,
      kind: "todo-released",
      data: { who: leaver?.name ?? "", what: task.body.replace(/\s+/g, " ").slice(0, 60) },
      href: `/board#${task.id}`,
    });
  }
}
