"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { Field, selectLook } from "@/components/ui/form";
import { SavableForm } from "@/components/ui/savable-form";
import { clockLabel, describeSlotLength } from "@/lib/booking/status";
import type { ConfirmChange, SettingsState } from "./actions";
import { useT } from "@/lib/i18n/client";

type Action = (previous: SettingsState, form: FormData) => Promise<SettingsState>;

const halfHours = Array.from({ length: 49 }, (_, index) => index * 30);

/** The small "open me" hint at the end of a row that unfolds. */
function Chevron() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6 shrink-0 transition-transform group-open:rotate-180">
      <path d="M5 9C8 12 10 14 12 16C14 14 16 12 19 9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

const questionButton =
  "min-h-11 rounded-full border-2 px-4 py-1.5 text-left text-sm font-bold outline-none transition-transform focus-visible:ring-4 focus-visible:ring-fjord focus-visible:ring-offset-2 focus-visible:ring-offset-paper active:scale-[0.97]";

/**
 * The question a change that cancels or moves bookings asks before it is saved. It is a
 * form of its own, holding what was sent the first time, so pressing yes sends exactly
 * that again together with the mark of what was asked.
 */
function Question({ confirm, action, pending, onKeep }: { confirm: ConfirmChange; action: (form: FormData) => void; pending: boolean; onKeep: () => void }) {
  const t = useT();
  const text = useRef<HTMLParagraphElement>(null);
  // Put the keyboard and screen reader on the question when it appears.
  useEffect(() => {
    text.current?.focus();
  }, [confirm.mark]);
  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border-2 border-barn p-4" data-testid="confirm-change">
      {Object.entries(confirm.values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <input type="hidden" name="agreed" value={confirm.mark} />
      <p ref={text} tabIndex={-1} role="alert" className="font-semibold outline-none">
        {confirm.message}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onKeep} className={`${questionButton} border-ink`}>
          {t("Keep as it is")}
        </button>
        <button type="submit" aria-disabled={pending} className={`${questionButton} border-barn bg-barn text-paper ${pending ? "opacity-70" : ""}`}>
          {pending ? t("Working…") : confirm.button}
        </button>
      </div>
    </form>
  );
}

/** A settings action, and the question it last came back with, until that is answered. */
function useAsking(action: Action) {
  const [state, formAction, pending] = useActionState(action, undefined);
  // Each answer from the server is a new object: a new one opens its question again.
  const [answered, setAnswered] = useState<SettingsState>(undefined);
  const asking = state?.confirm && answered !== state ? state.confirm : undefined;
  return { state, formAction, pending, asking, keep: () => setAnswered(state) };
}

export type ResourceFormValues = {
  id: string;
  kind: "shower" | "washer" | "dryer";
  name: string;
  enabled: boolean;
  slotMinutes: number;
  opensAt: number;
  closesAt: number;
  bookAheadDays: number;
};

export function ResourceForm({
  resource,
  slotLengths,
  action,
  remove,
  open = false,
}: {
  resource: ResourceFormValues;
  slotLengths: readonly number[];
  action: Action;
  /**
   * Present only when there is another of the same kind, so this one may go. The question
   * says what removing it will do, with how many bookings go with it.
   */
  remove?: { action: () => Promise<SettingsState>; question: string };
  /** Start unfolded, for the one someone came here to change. */
  open?: boolean;
}) {
  const t = useT();
  const { state, formAction, pending, asking, keep } = useAsking(action);
  const summary = resource.enabled
    ? t`${describeSlotLength(resource.slotMinutes, t)} slots, ${clockLabel(resource.opensAt)} to ${clockLabel(resource.closesAt)}`
    : t("Switched off");

  return (
    <details id={resource.id} open={open} className="group scroll-mt-6 border-b-2 border-ink/15" data-testid={`resource-${resource.kind}`} data-name={resource.name}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg py-4 outline-none focus-visible:ring-4 focus-visible:ring-fjord [&::-webkit-details-marker]:hidden">
        <span className="flex flex-col">
          <span className="type-display text-3xl">{resource.name}</span>
          <span className="text-ink-soft">{summary}</span>
        </span>
        <Chevron />
      </summary>
      <div className="pb-6">
        {asking ? (
          <Question confirm={asking} action={formAction} pending={pending} onKeep={keep} />
        ) : (
        <SavableForm action={formAction} state={state} resetKey={JSON.stringify(resource)} variant="primary">
          <Field label={t("Name")} name="name" defaultValue={resource.name} maxLength={30} />
          <label className="flex flex-col gap-1">
            <span className="flex items-center gap-3 text-lg font-semibold">
              <input type="checkbox" name="enabled" defaultChecked={resource.enabled} className="size-6 accent-ink" />
              {t("Can be booked")}
            </span>
            <span className="text-sm text-ink-soft">{t("Untick if your home doesn't have one, or it is broken. Nobody can book it then, and its upcoming bookings are cancelled.")}</span>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold">{t("Slot length")}</span>
            <select name="slotMinutes" defaultValue={resource.slotMinutes} className={selectLook}>
              {slotLengths.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {minutes < 60 ? t`${minutes} minutes` : minutes === 60 ? t("1 hour") : t`${minutes / 60} hours`}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">{t("Bookable from")}</span>
              <select name="opensAt" defaultValue={clockLabel(resource.opensAt)} className={selectLook}>
                {halfHours.slice(0, -1).map((minutes) => (
                  <option key={minutes}>{clockLabel(minutes)}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">{t("Until")}</span>
              <select name="closesAt" defaultValue={clockLabel(resource.closesAt)} className={selectLook}>
                {halfHours.slice(1).map((minutes) => (
                  <option key={minutes}>{clockLabel(minutes)}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="text-sm text-ink-soft">{t("Upcoming bookings that no longer fit a new slot length or new hours are cancelled. You are told how many first.")}</p>
          <Field
            label={t("Book up to this many days ahead")}
            hint={t("0 means today only.")}
            name="bookAheadDays"
            type="number"
            inputMode="numeric"
            min={0}
            max={30}
            defaultValue={resource.bookAheadDays}
          />
        </SavableForm>
        )}
        {remove && !asking ? (
          <div className="pt-4">
            <ActionButton align="start" label={t`Remove ${resource.name}`} confirm={remove.question} action={remove.action}>
              {t("Remove")}
            </ActionButton>
          </div>
        ) : null}
      </div>
    </details>
  );
}

/** The daily cap and "two in a row": one rule for every shower (or washer, or dryer) there is. */
export function KindRuleForm({ kind, rule, scope, action }: { kind: string; rule: { maxPerDay: number; allowBackToBack: boolean }; scope: string; action: Action }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  return (
    <div className="flex flex-col gap-3 rounded-2xl border-2 border-ink/15 p-4" data-testid={`rule-${kind}`}>
      <p className="font-bold">{scope}</p>
      <SavableForm action={formAction} state={state} resetKey={JSON.stringify(rule)} variant="primary">
        <Field
          label={t("Slots per person a day")}
          hint={t("Lowering it cancels nothing: bookings already made stay.")}
          name="maxPerDay"
          type="number"
          inputMode="numeric"
          min={1}
          max={12}
          defaultValue={rule.maxPerDay}
        />
        <label className="flex items-center gap-3 text-lg font-semibold">
          <input type="checkbox" name="allowBackToBack" defaultChecked={rule.allowBackToBack} className="size-6 accent-ink" />
          {t("Allow two slots in a row")}
        </label>
      </SavableForm>
    </div>
  );
}

export function RenameForm({ name, action }: { name: string; action: Action }) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  return (
    <SavableForm action={formAction} state={state} resetKey={name} saveLabel={t("Save name")}>
      <Field label={t("Household name")} name="name" defaultValue={name} maxLength={40} />
    </SavableForm>
  );
}

export function TimeZoneForm({ timeZone, zones, action }: { timeZone: string; zones: readonly string[]; action: Action }) {
  const t = useT();
  const { state, formAction, pending, asking, keep } = useAsking(action);
  if (asking) return <Question confirm={asking} action={formAction} pending={pending} onKeep={keep} />;
  return (
    // One choice, so picking it is enough: it saves, or asks first when bookings or happenings are affected.
    <SavableForm action={formAction} state={state} resetKey={timeZone} autoSave>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">{t("Time zone")}</span>
        <select name="timeZone" defaultValue={timeZone} className={selectLook}>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <span className="text-sm text-ink-soft">
          {t("Times are shown in this zone for everyone. Changing it keeps upcoming bookings and happenings at the same time of day, and asks first.")}
        </span>
      </label>
    </SavableForm>
  );
}

export function ExtrasForm({
  extras,
  enabled,
  action,
}: {
  extras: readonly { key: string; name: string; blurb: string }[];
  enabled: readonly string[];
  action: Action;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, undefined);
  return (
    // Like the time zone below it: a tick saves itself. A change that needs a button
    // you have to scroll to gets lost when someone walks away.
    <SavableForm action={formAction} state={state} resetKey={enabled.join(",")} autoSave>
      {extras.map((extra) => (
        <label key={extra.key} className="flex flex-col gap-1">
          <span className="flex items-center gap-3 text-lg font-semibold">
            <input type="checkbox" name={extra.key} defaultChecked={enabled.includes(extra.key)} className="size-6 accent-ink" />
            {t(extra.name)}
          </span>
          <span className="text-sm text-ink-soft">{t(extra.blurb)}</span>
        </label>
      ))}
    </SavableForm>
  );
}
