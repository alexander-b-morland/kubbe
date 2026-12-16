import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { dinner, user } from "@/db/schema";
import { PATH_HEADER } from "@/lib/safe-next";

// A link to a roommate or a dinner that does not exist gets a real 404.
//
// The pages show "not found" themselves, but by the time they know, the response has
// already started as 200 (every screen streams, see the Next.js streaming guide). So the
// address is checked here, before the page renders. Only whether the thing exists at all
// is checked: whether it belongs to the reader's household is still decided by the page,
// which shows the same "not found" for both.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function exists(kind: string, id: string): Promise<boolean> {
  if (kind === "dinner") {
    if (!UUID.test(id)) return false;
    const [found] = await db.select({ id: dinner.id }).from(dinner).where(eq(dinner.id, id)).limit(1);
    return Boolean(found);
  }
  if (id.length === 0 || id.length > 100) return false;
  const [found] = await db.select({ id: user.id }).from(user).where(eq(user.id, id)).limit(1);
  return Boolean(found);
}

/** Hand the request on, with the address that was asked for where the screens can read it. */
function onward(request: NextRequest) {
  const headers = new Headers(request.headers);
  // Always written here, so a value sent from outside never gets through on these paths.
  headers.set(PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

export async function proxy(request: NextRequest) {
  const [, kind, id = "", ...rest] = request.nextUrl.pathname.split("/");
  const checked = (kind === "people" || kind === "dinner") && id !== "" && rest.length === 0;
  // Server actions on these screens arrive as POSTs: they check for themselves.
  if (!checked || (request.method !== "GET" && request.method !== "HEAD")) return onward(request);
  try {
    if (await exists(kind, decodeURIComponent(id))) return onward(request);
  } catch {
    // If the database cannot be asked, let the page answer as before.
    return onward(request);
  }
  // An address no route has: Next.js renders the not-found screen with a 404.
  return NextResponse.rewrite(new URL("/_gone", request.url));
}

// The signed-in screens. Each sends a signed-out visitor to sign in, and the address
// noted above is what brings them back afterwards (see signInPathFor).
export const config = {
  matcher: [
    "/home",
    "/calendar",
    "/settings/:path*",
    "/profile",
    "/shower",
    "/laundry",
    "/cleaning",
    "/dinner/:path*",
    "/shopping",
    "/expenses/:path*",
    "/happenings",
    "/board",
    "/people/:id",
  ],
};
