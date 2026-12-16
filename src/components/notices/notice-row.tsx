import Link from "next/link";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar/avatar";
import type { PersonLike } from "@/components/avatar/person";

const ring = "outline-none focus-visible:ring-4 focus-visible:ring-fjord";

/**
 * One line of "what changed": whoever did it, the sentence (a link to where it shows),
 * and when. Used on Home for what is not seen yet and on the full list for everything.
 */
export function NoticeRow({
  actor,
  sentence,
  href,
  when,
  kind,
  tag,
}: {
  actor?: PersonLike;
  sentence: string;
  href?: string | null;
  when: string;
  kind: string;
  /** A small word after the time: "New" on the full list. */
  tag?: ReactNode;
}) {
  return (
    <li data-testid="notice" data-kind={kind} className="flex items-start gap-3 border-b-2 border-ink/15 py-3">
      {/* Something nobody here did (a to-do released by a move) keeps the same indent. */}
      {actor ? <Avatar avatar={actor.avatar} colour={actor.colour} className="size-9 shrink-0" /> : <span aria-hidden="true" className="size-9 shrink-0 rounded-full border-2 border-dashed border-ink/25" />}
      <div className="flex min-w-0 flex-col">
        {href ? (
          <Link href={href} className={`rounded text-lg font-semibold break-words underline-offset-4 hover:underline ${ring}`}>
            {sentence}
          </Link>
        ) : (
          <span className="text-lg font-semibold break-words">{sentence}</span>
        )}
        <span className="flex flex-wrap items-center gap-x-2 text-ink-soft">
          {when}
          {tag}
        </span>
      </div>
    </li>
  );
}
