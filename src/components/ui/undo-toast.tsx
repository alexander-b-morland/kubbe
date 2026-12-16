"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useT } from "@/lib/i18n/client";

// "Removed oat milk. Undo": for something small that is taken away many times in a row,
// where a question before each one is tedious. The thing goes at once, and for a few
// seconds one press brings it back. Anything bigger still asks first (ActionButton's
// `confirm`): an undo only fits where the server can put the thing back exactly as it was.
//
// The screen that removes something calls `offerUndo`. The toast itself is mounted once,
// in the signed-in layout, because the row that was pressed is gone by the time it shows.

export type UndoOffer = {
  /** What happened, as a sentence: "Removed oat milk." */
  message: string;
  /** Puts it back. An `error` is shown in the toast, in the reader's language. */
  undo: () => Promise<{ error?: string } | undefined>;
};

/** How long the offer stands. Long enough to read it and reach the button. */
export const UNDO_SECONDS = 8;

type Shown = (UndoOffer & { id: number }) | null;
/** Something said in the toast with nothing to press: how an undo went, or why a press did nothing. */
type Said = { id: number; text: string; failed: boolean } | null;

let current: Shown = null;
let said: Said = null;
let counter = 0;
const listeners = new Set<() => void>();

function set(next: Shown, say: Said = null) {
  current = next;
  said = say;
  listeners.forEach((listener) => listener());
}

/** Offer to undo what was just done. A newer offer replaces the one showing. */
export function offerUndo(offer: UndoOffer) {
  set({ ...offer, id: ++counter });
}

/**
 * Say why a press did nothing, when the place it would have been said is gone. A button
 * in a list shows its error beside itself, but "that was already removed" arrives with
 * a fresh list that no longer has the row, or the button. Already in the reader's language.
 */
export function sayInToast(text: string) {
  set(null, { id: ++counter, text, failed: true });
}

const getSaid = () => said;

/**
 * For a button in a list: gives back a function that says a refusal in the toast if the
 * button has gone from the screen by then (and does nothing if it is still there, where
 * the refusal is shown beside it). Call it from the action itself, not from what is
 * drawn: when the row goes away, the answer never reaches the button.
 */
export function useSayIfGone(): (text: string) => void {
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (text) => {
    setTimeout(() => {
      if (!here.current) sayInToast(text);
    }, 500);
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The one place undo offers show: bottom of the screen, above the navigation on a phone. */
export function UndoToast() {
  const t = useT();
  const offer = useSyncExternalStore(subscribe, () => current, () => null);
  // What the last press led to, said in the same place for a moment.
  const outcome = useSyncExternalStore(subscribe, getSaid, () => null);
  const [working, setWorking] = useState(false);
  // The clock stops while the pointer or the keyboard is on the toast.
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (!offer || held || working) return;
    const timer = setTimeout(() => set(null), UNDO_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [offer, held, working]);

  useEffect(() => {
    if (!outcome || held) return;
    const timer = setTimeout(() => said?.id === outcome.id && set(current), 6000);
    return () => clearTimeout(timer);
  }, [outcome, held]);

  async function undo(asked: NonNullable<Shown>) {
    setWorking(true);
    let problem: string | undefined;
    try {
      problem = (await asked.undo())?.error;
    } catch {
      problem = "Couldn't reach Kubbe. Check your connection and try again.";
    }
    setWorking(false);
    setHeld(false);
    // A newer offer made meanwhile stays; this one's answer is said only if nothing replaced it.
    if (current?.id === asked.id) set(null, { id: ++counter, text: problem ? t.loose(problem) : t("Put back."), failed: Boolean(problem) });
  }

  return (
    // Always in the page, so a screen reader hears what appears in it. It takes no room
    // and catches no presses while empty.
    <div
      role="status"
      aria-live="polite"
      data-testid="undo-toast"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-3 lg:bottom-6 lg:left-56"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {offer ? (
        <div key={offer.id} className="undo-toast pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl border-2 border-ink bg-ink py-2 pr-2 pl-4 text-paper shadow-lg">
          <span className="min-w-0 font-semibold break-words">{offer.message}</span>
          <button
            type="button"
            onClick={() => undo(offer)}
            aria-disabled={working}
            className="min-h-11 shrink-0 rounded-full border-2 border-paper bg-paper px-4 font-bold text-ink outline-none focus-visible:ring-4 focus-visible:ring-paper focus-visible:ring-offset-2 focus-visible:ring-offset-ink"
          >
            {working ? t("Putting it back…") : t("Undo")}
          </button>
        </div>
      ) : outcome ? (
        <p data-testid="toast-said" className={`pointer-events-auto max-w-md rounded-2xl border-2 px-4 py-3 font-semibold ${outcome.failed ? "border-barn bg-paper text-barn" : "border-ink bg-ink text-paper"}`}>{outcome.text}</p>
      ) : null}
    </div>
  );
}
