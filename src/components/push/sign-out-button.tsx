"use client";

import type { ReactNode } from "react";
import { unsubscribePushAction } from "@/lib/push/actions";
import { unsubscribe } from "./browser";

/**
 * Sign out of this phone or computer. Its reminders go with it: whoever picks it up next
 * should not see what the person who signed out is cooking.
 */
export function SignOutButton({ signOut, className, children }: { signOut: () => Promise<void>; className: string; children: ReactNode }) {
  return (
    <form
      action={async () => {
        try {
          const endpoint = await unsubscribe();
          if (endpoint) await unsubscribePushAction(endpoint);
        } catch {
          // Signing out matters more than tidying up.
        }
        await signOut();
      }}
    >
      <button type="submit" className={className}>
        {children}
      </button>
    </form>
  );
}
