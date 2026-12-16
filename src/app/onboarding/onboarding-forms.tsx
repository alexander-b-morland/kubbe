"use client";

import { useActionState } from "react";
import { Field, FormError, SubmitButton } from "@/components/ui/form";
import { joinHouseholdAction } from "./actions";
import { useT } from "@/lib/i18n/client";

export function JoinHouseholdForm({ code }: { code?: string }) {
  const t = useT();
  const [state, action] = useActionState(joinHouseholdAction, undefined);
  return (
    <form action={action} noValidate className="flex flex-col gap-4">
      <Field
        label={t("Join code")}
        name="code"
        placeholder={t("ABC D2F")}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        maxLength={12}
        defaultValue={state?.values?.code ?? code}
        look="code"
      />
      <FormError message={state?.error} />
      <SubmitButton pendingLabel={t("Joining…")} variant="secondary">
        {t("Join household")}
      </SubmitButton>
    </form>
  );
}

/** Joining from an invite link: the code is already known, so there is one button. */
export function JoinByLinkForm({ code, name }: { code: string; name: string }) {
  const t = useT();
  const [state, action] = useActionState(joinHouseholdAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="code" value={code} />
      <FormError message={state?.error} />
      <SubmitButton pendingLabel={t("Joining…")}>{t`Join ${name}`}</SubmitButton>
    </form>
  );
}
