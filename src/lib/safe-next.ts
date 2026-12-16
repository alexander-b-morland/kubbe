/**
 * Where to go after signing in or up: the link the person opened while signed out.
 *
 * Only two kinds of address are accepted, each in exactly its own shape:
 *
 * - an invite link, `/join/<code>`;
 * - one of the app's own screens, from the fixed list below, with at most the few
 *   query values those screens read.
 *
 * Everything else falls back. Checking for "starts with a slash" is not enough, because
 * browsers treat paths such as "/\evil.com" and "//evil.com" as another site. So nothing
 * is passed through as it came: the address must be made only of plain letters, digits,
 * "/", "-" and "_" (no backslash, no "%", no "@", no ":", no dots), its path must be on
 * the list, and the answer is put together again from the checked parts.
 *
 * An anchor ("#note") never reaches the server, so it cannot be kept.
 */

const INVITE = /^\/join\/[A-Za-z0-9]{1,12}$/;

/** The tabs and the areas, and the screens below them that have no id in their address. */
const SCREENS: ReadonlySet<string> = new Set([
  "/home",
  "/home/changes",
  "/calendar",
  "/settings",
  "/settings/rules",
  "/profile",
  "/shower",
  "/laundry",
  "/cleaning",
  "/dinner",
  "/shopping",
  "/expenses",
  "/happenings",
  "/board",
]);

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
/** An account's id: letters and digits, as the auth library makes them. */
const ID = "[A-Za-z0-9]{1,64}";

/** Screens for one roommate or one dinner. Whether it exists, and is the reader's to see, is the screen's own check. */
const WITH_ID = [new RegExp(`^/people/(${ID}|${UUID})$`), new RegExp(`^/dinner/${UUID}$`), new RegExp(`^/expenses/with/(${ID}|${UUID})$`)];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const uuid = new RegExp(`^${UUID}$`);
const id = new RegExp(`^(${ID}|${UUID})$`);

/** The query values the screens read, and what each may look like. Anything else is refused. */
const QUERY: Readonly<Record<string, RegExp>> = {
  day: DAY,
  month: MONTH,
  view: /^(month|week|day)$/,
  who: id,
  shower: uuid,
  machine: uuid,
};

/** Whether a path, without its query, is one of the app's own screens. */
export function isAppPath(path: string): boolean {
  return SCREENS.has(path) || WITH_ID.some((shape) => shape.test(path));
}

export function safeNextPath(next: unknown, fallback: string): string {
  if (typeof next !== "string" || next.length > 300) return fallback;
  if (INVITE.test(next)) return next;
  // One slash, then only characters that cannot start another site or hide one.
  if (!/^\/[A-Za-z0-9/_-]*(\?[A-Za-z0-9=&_-]*)?$/.test(next) || next.includes("//")) return fallback;
  const [path, query = ""] = next.split("?");
  if (!isAppPath(path)) return fallback;
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const [key, value = "", ...more] = pair.split("=");
    if (more.length > 0 || seen.has(key) || !Object.hasOwn(QUERY, key) || !QUERY[key].test(value)) return fallback;
    seen.add(key);
    kept.push(`${key}=${value}`);
  }
  return kept.length > 0 ? `${path}?${kept.join("&")}` : path;
}

/** The request header the proxy writes the address being asked for into. */
export const PATH_HEADER = "x-kubbe-path";

/**
 * The sign-in address for someone who opened `asked` while signed out: it carries the
 * link along when the link is one safeNextPath accepts, with its query when that is
 * acceptable too, and is the plain sign-in screen otherwise.
 */
export function signInPathFor(asked: string | null | undefined): string {
  if (!asked) return "/sign-in";
  const next = safeNextPath(asked, "") || safeNextPath(asked.split("?")[0], "");
  // Home is where signing in leads anyway.
  return next && next !== "/home" ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in";
}
