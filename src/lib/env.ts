import { z } from "zod";

// Server-side environment. A missing value is a startup error: there are no fallback secrets.
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().url().optional(),
  // Optional. With it, dinner ideas come from Claude; without it, from the built-in cookbook.
  ANTHROPIC_API_KEY: z.string().optional(),
  // Optional, all four. With the three VAPID values, people can ask to be reminded on
  // their phone; with CRON_SECRET as well, the scheduled call that sends the reminders is
  // let in. Without them reminders are off and nothing else changes. Their shape is
  // checked where they are used (src/lib/push/config.ts), so a typo never stops the app.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  CRON_SECRET: z.string().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const missing = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
  throw new Error(`Missing or invalid environment variables: ${missing}. See .env.example.`);
}

export const env = parsed.data;
