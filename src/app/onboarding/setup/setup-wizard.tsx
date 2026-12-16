"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { RoomArt } from "@/components/illustrations/room-art";
import { Field, focusRing, FormError, selectLook } from "@/components/ui/form";
import { areaOf } from "@/lib/areas";
import { clockLabel, describeDuration, HALF_HOURS } from "@/lib/booking/status";
import { describeInterval } from "@/lib/cleaning/rota";
import { INTERVALS, MAX_AREAS, SUGGESTED_AREAS } from "@/lib/cleaning/schema";
import { EXTRAS } from "@/lib/extras";
import { useT } from "@/lib/i18n/client";
import { MAX_PER_KIND, SLOT_LENGTHS } from "@/lib/settings-schema";
import { DEFAULT_TIME_ZONE, problemAtStep, SETUP_STEPS, setupDefaults, type SetupForm } from "@/lib/setup";
import { setUpHouseholdAction, type SetupState } from "../actions";

const noSubscription = () => () => {};

const counts = Array.from({ length: MAX_PER_KIND + 1 }, (_, index) => index);

// What each step wears: its area's colour and drawing. The first step belongs to no area.
const ink = { band: "bg-ink text-paper", vars: {} };
const looks = {
  household: { ...ink, art: null },
  shower: areaOf("shower"),
  laundry: areaOf("laundry"),
  cleaning: areaOf("cleaning"),
  more: areaOf("dinner"),
} as const;

function Pick({ label, hint, value, onChange, children, testId }: { label: string; hint?: string; value: string; onChange: (value: string) => void; children: ReactNode; testId?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={selectLook} data-testid={testId}>
        {children}
      </select>
      {hint ? <span className="text-sm text-ink-soft">{hint}</span> : null}
    </label>
  );
}

function Tick({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-center gap-3 text-lg font-semibold">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-6 shrink-0 accent-ink" />
        {label}
      </span>
      {hint ? <span className="text-sm text-ink-soft">{hint}</span> : null}
    </label>
  );
}

/** "Bookable from" and "Until": the hours outside which nobody can book. */
function Hours({ opens, closes, onOpens, onCloses }: { opens: string; closes: string; onOpens: (value: string) => void; onCloses: (value: string) => void }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-3">
        <Pick label={t("Bookable from")} value={opens} onChange={onOpens}>
          {HALF_HOURS.slice(0, -1).map((minutes) => (
            <option key={minutes}>{clockLabel(minutes)}</option>
          ))}
        </Pick>
        <Pick label={t("Until")} value={closes} onChange={onCloses}>
          {HALF_HOURS.slice(1).map((minutes) => (
            <option key={minutes}>{clockLabel(minutes)}</option>
          ))}
        </Pick>
      </div>
      <span className="text-sm text-ink-soft">{t("Outside these hours nobody can book, so they are your quiet hours.")}</span>
    </div>
  );
}

function SlotLength({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const t = useT();
  return (
    <Pick label={label} value={value} onChange={onChange}>
      {SLOT_LENGTHS.map((minutes) => (
        <option key={minutes} value={minutes}>
          {describeDuration(minutes, t)}
        </option>
      ))}
    </Pick>
  );
}

const buttonLook = `flex h-14 items-center justify-center rounded-full px-6 text-lg font-bold transition-transform active:scale-[0.98] ${focusRing}`;

/**
 * The first-time setup. One step at a time, every value filled in, so Next all the way
 * through is a household that works. Nothing exists until the last button: what is
 * chosen is held here, checked on each Next with the rules the server uses, and sent
 * once at the end.
 */
export function SetupWizard({ zones }: { zones: readonly string[] }) {
  const t = useT();
  const [state, send, pending] = useActionState(setUpHouseholdAction, undefined);
  const [form, setForm] = useState<SetupForm>(() => setupDefaults(DEFAULT_TIME_ZONE, t));
  const [index, setIndex] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  // A room or chore being typed, not yet added to the list.
  const [own, setOwn] = useState("");

  // The time zone starts as this device's, when the server knows it. Picking one overrides that.
  const deviceZone = useSyncExternalStore(noSubscription, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "");
  const [pickedZone, setPickedZone] = useState<string | null>(null);
  const timeZone = pickedZone ?? (zones.includes(deviceZone) ? deviceZone : form.timeZone);

  // The server refused something: go to the step it is on. Each answer is a new object.
  const [handled, setHandled] = useState<SetupState>(undefined);
  if (state && state !== handled) {
    setHandled(state);
    setIndex(SETUP_STEPS.indexOf(state.step));
    setProblem(state.error);
  }

  // A new step starts at its heading, for the keyboard and for a screen reader.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(index);
  useEffect(() => {
    if (shown.current === index) return;
    shown.current = index;
    heading.current?.focus();
    window.scrollTo({ top: 0 });
  }, [index]);

  const step = SETUP_STEPS[index];
  const last = index === SETUP_STEPS.length - 1;
  const look = looks[step];
  const set = <Key extends keyof SetupForm>(key: Key, value: SetupForm[Key]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setProblem(null);
  };

  const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
  const withOwn = (areas: string[]) => (own.trim() !== "" && !areas.some((name) => sameName(name, own)) ? [...areas, own.trim()] : areas);
  const suggested = SUGGESTED_AREAS.map((room) => t(room.name));
  // The suggestions, then whatever was added by hand.
  const rooms = [...suggested, ...form.areas.filter((name) => !suggested.some((other) => sameName(other, name)))];

  function addOwn() {
    if (own.trim() === "") return;
    set("areas", withOwn(form.areas));
    setOwn("");
  }

  function next(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    // Something typed but not added still counts.
    const values: SetupForm = { ...form, timeZone, areas: withOwn(form.areas) };
    const found = problemAtStep(values, step);
    setProblem(found);
    if (found) return;
    if (!last) {
      if (step === "cleaning") addOwn();
      setIndex(index + 1);
      return;
    }
    startTransition(() => send(values));
  }

  const titles = {
    household: t("Your household"),
    shower: t("Shower"),
    laundry: t("Laundry"),
    cleaning: t("Cleaning"),
    more: t("What you use"),
  };
  const hasLaundry = form.washers !== "0" || form.dryers !== "0";

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col" style={look.vars as CSSProperties}>
      <header className={`flex items-start justify-between gap-3 p-6 pt-8 ${look.band}`}>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold" data-testid="setup-step">{t`Step ${index + 1} of ${SETUP_STEPS.length}`}</p>
          <h1 ref={heading} tabIndex={-1} className="type-display text-5xl break-words outline-none">
            {titles[step]}
          </h1>
        </div>
        {look.art ? <RoomArt key={step} room={look.art} animate className="size-20 shrink-0" /> : null}
      </header>

      <form onSubmit={next} noValidate className="flex flex-1 flex-col gap-5 p-6">
        {step === "household" ? (
          <>
            <p>{t("Every step is filled in already. Change what does not fit and press Next. All of it can be changed later under Household.")}</p>
            <Field label={t("Household name")} name="name" placeholder={t("Kollektivet")} maxLength={40} value={form.name} onChange={(event) => set("name", event.target.value)} autoFocus />
            <Pick
              label={t("Time zone")}
              hint={t("Taken from this device. Times are shown in this zone for everyone.")}
              value={timeZone}
              onChange={(value) => {
                setPickedZone(value);
                setProblem(null);
              }}
              testId="setup-zone"
            >
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll("_", " ")}
                </option>
              ))}
            </Pick>
          </>
        ) : null}

        {step === "shower" ? (
          <>
            <Pick label={t("How many showers do you share?")} value={form.showers} onChange={(value) => set("showers", value)} testId="setup-showers">
              {counts.map((count) => (
                <option key={count} value={count}>
                  {count === 0 ? t("None to book") : count}
                </option>
              ))}
            </Pick>
            {form.showers === "0" ? (
              <p className="text-ink-soft">{t("Shower booking starts switched off. You can switch it on under Household.")}</p>
            ) : (
              <>
                <SlotLength label={t("Slot length")} value={form.showerSlot} onChange={(value) => set("showerSlot", value)} />
                <Field
                  label={t("Slots per person a day")}
                  name="showerMax"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={12}
                  value={form.showerMax}
                  onChange={(event) => set("showerMax", event.target.value)}
                />
                <Tick label={t("Allow two slots in a row")} checked={form.showerInRow} onChange={(checked) => set("showerInRow", checked)} />
                <Hours opens={form.showerOpens} closes={form.showerCloses} onOpens={(value) => set("showerOpens", value)} onCloses={(value) => set("showerCloses", value)} />
              </>
            )}
          </>
        ) : null}

        {step === "laundry" ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Pick label={t("Washing machines")} value={form.washers} onChange={(value) => set("washers", value)} testId="setup-washers">
                {counts.map((count) => (
                  <option key={count} value={count}>
                    {count === 0 ? t("None") : count}
                  </option>
                ))}
              </Pick>
              <Pick label={t("Dryers")} value={form.dryers} onChange={(value) => set("dryers", value)} testId="setup-dryers">
                {counts.map((count) => (
                  <option key={count} value={count}>
                    {count === 0 ? t("None") : count}
                  </option>
                ))}
              </Pick>
            </div>
            {hasLaundry ? (
              <>
                <SlotLength label={t("How long one load takes")} value={form.laundrySlot} onChange={(value) => set("laundrySlot", value)} />
                <Tick label={t("Allow two loads in a row")} checked={form.laundryInRow} onChange={(checked) => set("laundryInRow", checked)} />
                <Hours opens={form.laundryOpens} closes={form.laundryCloses} onOpens={(value) => set("laundryOpens", value)} onCloses={(value) => set("laundryCloses", value)} />
              </>
            ) : (
              <p className="text-ink-soft">{t("Laundry booking starts switched off. You can switch it on under Household.")}</p>
            )}
          </>
        ) : null}

        {step === "cleaning" ? (
          <>
            <Tick label={t("Take turns cleaning")} hint={t("Each room or chore goes round between everyone who lives there.")} checked={form.cleaning} onChange={(checked) => set("cleaning", checked)} />
            {form.cleaning ? (
              <>
                <fieldset className="flex flex-col gap-3">
                  <legend className="pb-2 text-sm font-semibold">{t("Rooms and chores")}</legend>
                  {rooms.map((name) => (
                    <Tick
                      key={name}
                      label={name}
                      checked={form.areas.some((other) => sameName(other, name))}
                      onChange={(checked) => set("areas", checked ? [...form.areas, name] : form.areas.filter((other) => !sameName(other, name)))}
                    />
                  ))}
                </fieldset>
                {rooms.length < MAX_AREAS ? (
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Field
                        label={t("Something else")}
                        name="own"
                        maxLength={30}
                        value={own}
                        onChange={(event) => setOwn(event.target.value)}
                        onKeyDown={(event) => {
                          // Enter adds to the list. It must not move on to the next step.
                          if (event.key !== "Enter") return;
                          event.preventDefault();
                          addOwn();
                        }}
                      />
                    </div>
                    <button type="button" onClick={addOwn} className={`${buttonLook} border-2 border-ink`}>
                      {t("Add")}
                    </button>
                  </div>
                ) : null}
                <Pick label={t("How often")} hint={t("The same for all of them to start with. Each can have its own rhythm under Cleaning.")} value={form.cleaningEvery} onChange={(value) => set("cleaningEvery", value)}>
                  {INTERVALS.map((days) => (
                    <option key={days} value={days}>
                      {describeInterval(days, t)}
                    </option>
                  ))}
                </Pick>
              </>
            ) : (
              <p className="text-ink-soft">{t("Cleaning starts switched off. You can switch it on under Household.")}</p>
            )}
          </>
        ) : null}

        {step === "more" ? (
          <>
            {EXTRAS.filter((extra) => extra.key === "dinner" || extra.key === "shopping" || extra.key === "expenses").map((extra) => (
              <Tick key={extra.key} label={t(extra.name)} hint={t(extra.blurb)} checked={form[extra.key as "dinner" | "shopping" | "expenses"]} onChange={(checked) => set(extra.key as "dinner" | "shopping" | "expenses", checked)} />
            ))}
            <p className="text-ink-soft">{t("Happenings and the noticeboard are switched on too. Anything can be switched on or off under Household.")}</p>
          </>
        ) : null}

        <FormError message={problem ?? undefined} />

        <div className="mt-auto flex gap-3 pt-4">
          {index === 0 ? (
            <Link href="/onboarding" className={`${buttonLook} border-2 border-ink`}>
              {t("Back")}
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => {
                setProblem(null);
                setIndex(index - 1);
              }}
              className={`${buttonLook} border-2 border-ink`}
            >
              {t("Back")}
            </button>
          )}
          <button type="submit" aria-disabled={pending} className={`${buttonLook} area-button flex-1 ${pending ? "opacity-70" : ""}`}>
            {last ? (pending ? t("Creating household…") : t("Create household")) : t("Next")}
          </button>
        </div>
      </form>
    </main>
  );
}
