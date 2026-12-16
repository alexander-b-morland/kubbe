"use client";

import { useEffect, useRef } from "react";

// What is being typed in a longer form survives a refresh. The text fields of the form
// are kept in this tab's sessionStorage as they are typed and put back when the form is
// next shown; a successful save forgets them. Nothing leaves the browser.
//
// Passwords are never kept: only plain text boxes and text areas are, and a field can
// opt out with `data-no-draft`. Signing out, or reaching the sign-in screens, forgets
// every draft (ForgetDrafts), so the next person at a shared computer finds none.

const PREFIX = "kubbe:draft:";
const FIELDS = 'textarea[name], input[name]:not([type]), input[name][type="text"]';

const fieldsOf = (form: HTMLFormElement) =>
  [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FIELDS)].filter((field) => !field.hasAttribute("data-no-draft") && !field.disabled);

/** Set a field the way typing would, so React and the form both notice. */
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function read(key: string): Record<string, string> | null {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return kept && typeof kept === "object" ? (kept as Record<string, string>) : null;
  } catch {
    // Storage switched off, or something else wrote there: there is no draft.
    return null;
  }
}

/**
 * Put inside a form to keep its text through a refresh. `id` names the form ("note",
 * "profile"); `saved` is true once the form's own save has succeeded, which forgets
 * the draft.
 */
export function Draft({ id, saved }: { id: string; saved?: boolean }) {
  const marker = useRef<HTMLSpanElement>(null);
  const key = PREFIX + id;

  useEffect(() => {
    const form = marker.current?.closest("form");
    if (!form) return;
    // After the form has settled: a form that only shows Save once something changed
    // must first have noted what it started with.
    const restore = setTimeout(() => {
      const kept = read(key);
      if (!kept) return;
      for (const field of fieldsOf(form)) {
        const value = kept[field.name];
        if (typeof value === "string" && value !== field.value) type(field, value.slice(0, 5000));
      }
    });
    const keep = () => {
      const values = Object.fromEntries(fieldsOf(form).map((field) => [field.name, field.value]));
      try {
        if (Object.values(values).some((value) => value !== "")) sessionStorage.setItem(key, JSON.stringify(values));
        else sessionStorage.removeItem(key);
      } catch {
        // No room, or no storage: the form works as it did without drafts.
      }
    };
    form.addEventListener("input", keep);
    return () => {
      clearTimeout(restore);
      form.removeEventListener("input", keep);
    };
  }, [key]);

  useEffect(() => {
    if (!saved) return;
    try {
      sessionStorage.removeItem(key);
    } catch {}
  }, [saved, key]);

  return <span ref={marker} hidden />;
}

/** Forget every draft in this tab. Mounted on the signed-out screens. */
export function ForgetDrafts() {
  useEffect(() => {
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
    } catch {}
  }, []);
  return null;
}
