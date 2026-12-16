"use client";

import { useEffect, useState, useTransition } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { useT } from "@/lib/i18n/client";
import { pushIsMineAction, saveReminderChoicesAction, sendTestPushAction, subscribePushAction, unsubscribePushAction } from "@/lib/push/actions";
import { currentSubscription, isApplePhone, pushSupported, subscribe, unsubscribe } from "./browser";

type Status = "checking" | "unsupported" | "blocked" | "off" | "on";

const button =
  "min-h-11 w-fit rounded-full border-2 border-ink px-4 py-1.5 text-sm font-bold outline-none transition-transform focus-visible:ring-4 focus-visible:ring-fjord focus-visible:ring-offset-2 focus-visible:ring-offset-paper active:scale-[0.97]";

/**
 * "Remind me on this phone": the switch under You. Reminders are switched on per phone
 * or computer, because each browser has to be asked. Which reminders is the person's
 * choice and goes for all of them.
 */
export function PushSwitch({ publicKey, choices }: { publicKey: string; choices: { dinners: boolean; cleaning: boolean } }) {
  const t = useT();
  const [status, setStatus] = useState<Status>("checking");
  const [phone, setPhone] = useState(false);
  const [apple, setApple] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wants, setWants] = useState(choices);
  const [working, startWork] = useTransition();

  useEffect(() => {
    let current = true;
    const look = async (): Promise<Status> => {
      if (!pushSupported()) return "unsupported";
      if (Notification.permission === "denied") return "blocked";
      const subscription = await currentSubscription().catch(() => null);
      // The browser may hold a subscription someone else here switched on.
      return subscription && (await pushIsMineAction(subscription.endpoint)) ? "on" : "off";
    };
    look()
      .catch((): Status => "off")
      .then((found) => {
        if (!current) return;
        setPhone(window.matchMedia("(pointer: coarse)").matches);
        setApple(isApplePhone());
        setStatus(found);
      });
    return () => {
      current = false;
    };
  }, []);

  const switchOn = () =>
    startWork(async () => {
      setError(null);
      try {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          setStatus(permission === "denied" ? "blocked" : "off");
          return;
        }
        const subscription = await subscribe(publicKey);
        const result = await subscribePushAction(subscription.toJSON());
        if (result?.error) {
          setError(result.error);
          return;
        }
        setStatus("on");
      } catch {
        setError("This browser's reminders could not be switched on. Try again, or try another browser.");
      }
    });

  const switchOff = () =>
    startWork(async () => {
      setError(null);
      const endpoint = await unsubscribe();
      if (endpoint) await unsubscribePushAction(endpoint);
      setStatus("off");
    });

  const choose = (next: { dinners: boolean; cleaning: boolean }) => {
    const before = wants;
    setWants(next);
    startWork(async () => {
      const result = await saveReminderChoicesAction(next.dinners, next.cleaning);
      if (result?.error) {
        setWants(before);
        setError(result.error);
      }
    });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="reminders" data-status={status}>
      <p className="text-ink-soft">{t("A message on your phone before a dinner you are in for, and when a cleaning turn is yours.")}</p>
      {status === "checking" ? <p className="text-ink-soft">{t("Checking…")}</p> : null}
      {status === "unsupported" ? (
        <p role="note" className="rounded-2xl border-2 border-ink/25 p-4">
          {apple
            ? t("On an iPhone or iPad, put Kubbe on the Home Screen first: press Share in Safari, then Add to Home Screen. Open Kubbe from there and switch reminders on here.")
            : t("This browser cannot show reminders. Try Chrome, Edge, Firefox or Safari.")}
        </p>
      ) : null}
      {status === "blocked" ? (
        <p role="note" className="rounded-2xl border-2 border-ink/25 p-4">
          {t("Notifications from Kubbe are blocked in this browser. Allow them in the browser's settings for this site, then come back here.")}
        </p>
      ) : null}
      {status === "off" ? (
        <button key="on" type="button" onClick={switchOn} aria-disabled={working} className={`${button} area-button ${working ? "opacity-70" : ""}`}>
          {working ? t("Working…") : phone ? t("Remind me on this phone") : t("Remind me on this computer")}
        </button>
      ) : null}
      {status === "on" ? (
        <>
          <p role="status" className="font-bold text-spruce">
            {phone ? t("Reminders are on for this phone.") : t("Reminders are on for this computer.")}
          </p>
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm font-semibold">{t("Remind me of")}</legend>
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" className="size-5 accent-ink" checked={wants.dinners} onChange={(event) => choose({ ...wants, dinners: event.target.checked })} />
              {t("Dinners I am in for")}
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" className="size-5 accent-ink" checked={wants.cleaning} onChange={(event) => choose({ ...wants, cleaning: event.target.checked })} />
              {t("My cleaning turns")}
            </label>
          </fieldset>
          <div className="flex flex-wrap items-start gap-2">
            <ActionButton align="start" pendingLabel={t("Sending…")} action={sendTestPushAction}>
              {t("Send me one to try")}
            </ActionButton>
            <button key="off" type="button" onClick={switchOff} aria-disabled={working} className={`${button} ${working ? "opacity-70" : ""}`}>
              {phone ? t("Stop reminding me on this phone") : t("Stop reminding me on this computer")}
            </button>
          </div>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-semibold text-barn">
          {t.loose(error)}
        </p>
      ) : null}
    </div>
  );
}
