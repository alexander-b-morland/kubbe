"use client";

import { useActionState } from "react";
import { Field, FormError, Locked, SubmitButton } from "@/components/ui/form";
import { formatAmount } from "@/lib/money";
import { useT } from "@/lib/i18n/client";
import { repayAction, type ExpenseState } from "./actions";

/**
 * Record a repayment between two people: the whole of what is left by default, or any
 * part of it. `left` is what the screen says is left, and goes along with the press, so
 * the server can refuse it if that has changed meanwhile.
 */
export function RepayForm({ from, to, left, currency, label, button }: { from: string; to: string; left: number; currency: string; label: string; button: string }) {
  const t = useT();
  const [state, formAction] = useActionState<ExpenseState, FormData>(repayAction.bind(null, from, to, left), undefined);
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3" data-testid="repay-form">
      <Locked>
        <Field
          label={label}
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          defaultValue={state?.values?.amount ?? formatAmount(left, "").trim()}
          hint={t`The whole amount is ${formatAmount(left, currency)}. Change it to pay back a part.`}
        />
      </Locked>
      <FormError message={state?.error} />
      {state?.saved && state.message ? (
        <p role="status" className="text-sm font-bold text-spruce">
          {t.loose(state.message)}
        </p>
      ) : null}
      <SubmitButton pendingLabel={t("Saving…")}>{button}</SubmitButton>
    </form>
  );
}
