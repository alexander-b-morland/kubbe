"use client";

import { useActionState, useState, useTransition, type ReactNode } from "react";
import { Field, FormError, Locked, QuickAddForm, SubmitButton } from "@/components/ui/form";
import { offerUndo } from "@/components/ui/undo-toast";
import { addItemAction, payForBoughtAction, removeItemAction, restoreItemAction } from "./actions";
import { useT } from "@/lib/i18n/client";

/** Add things to the list, one after another. */
export function AddItemForm() {
  const t = useT();
  return <QuickAddForm action={addItemAction} name="name" label={t("Add to the list")} placeholder={t("Oat milk")} />;
}

/** "What did you pay for what you ticked off?" The answer becomes an expense. */
export function PayForm({ children }: { children: ReactNode }) {
  const t = useT();
  const [state, formAction] = useActionState(payForBoughtAction, undefined);
  return (
    <form action={formAction} noValidate className="flex flex-col gap-4">
      <Locked>
        <Field
          label={t("What did you pay for these?")}
          name="amount"
          inputMode="decimal"
          placeholder="349,50"
          defaultValue={state?.values?.amount}
          autoComplete="off"
        />
        {children}
      </Locked>
      <FormError message={state?.error} />
      <SubmitButton pendingLabel={t("Splitting…")} variant="secondary">
        {t("Split the cost")}
      </SubmitButton>
    </form>
  );
}

/**
 * Take something off the list. It goes at once, with no question: "Undo" is offered for
 * a few seconds instead, and brings it back as it was.
 */
export function RemoveItemButton({ itemId, name }: { itemId: string; name: string }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();

  function remove() {
    if (pending) return;
    setError(undefined);
    start(async () => {
      let result: Awaited<ReturnType<typeof removeItemAction>>;
      try {
        result = await removeItemAction(itemId);
      } catch {
        result = { error: "Couldn't reach Kubbe. Check your connection and try again." };
      }
      if (result?.error) setError(result.error);
      else if (result?.removed) offerUndo({ message: t`Removed ${result.removed.name}.`, undo: () => restoreItemAction(itemId) });
    });
  }

  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={remove}
        aria-label={`${t("Remove")}: ${name}`}
        aria-disabled={pending}
        className={`min-h-11 rounded border-2 border-transparent py-1.5 font-bold underline underline-offset-4 outline-none focus-visible:ring-4 focus-visible:ring-fjord focus-visible:ring-offset-2 focus-visible:ring-offset-paper ${pending ? "opacity-70" : ""}`}
      >
        {pending ? t("Working…") : t("Remove")}
      </button>
      {error ? (
        <p role="alert" className="max-w-64 text-right text-sm font-semibold text-barn">
          {t.loose(error)}
        </p>
      ) : null}
    </span>
  );
}
