import type { Metadata } from "next";
import { TabHeader, type Back } from "@/components/area/area-header";
import { RoomArt } from "@/components/illustrations/room-art";
import { ActionButton } from "@/components/ui/action-button";
import { listResources } from "@/lib/booking/service";
import { clockLabel, describeSlotLength } from "@/lib/booking/status";
import { requireHousehold } from "@/lib/session";
import { whose } from "@/lib/booking/changes";
import { kindRule } from "@/lib/booking/rules";
import { listBookingsNotEnded, SLOT_LENGTHS } from "@/lib/settings";
import { addResourceAction, removeResourceAction, updateKindRuleAction, updateResourceAction } from "../actions";
import { KindRuleForm, ResourceForm } from "../settings-forms";
import { m } from "@/lib/i18n";
import { getT } from "@/lib/i18n/server";

// This screen depends on who is signed in, so it is rendered per request.
export const instant = false;

export const metadata: Metadata = { title: "Booking rules" };

// Where the way back leads. Only these: the value comes from the address bar.
const cameFrom: Record<string, Back> = {
  shower: { href: "/shower", label: m("Shower") },
  laundry: { href: "/laundry", label: m("Laundry") },
};

const groups = [
  { kind: "shower", title: m("Showers"), one: m("shower"), scope: m("For each person, across all showers"), art: "shower", band: "bg-fjord text-paper" },
  { kind: "washer", title: m("Washing machines"), one: m("washing machine"), scope: m("For each person, across all washing machines"), art: "laundry", band: "bg-ochre text-ink" },
  { kind: "dryer", title: m("Dryers"), one: m("dryer"), scope: m("For each person, across all dryers"), art: "dryer", band: "bg-ochre text-ink" },
] as const;

export default async function RulesPage({ searchParams }: PageProps<"/settings/rules">) {
  const t = await getT();
  const { household, membership } = await requireHousehold();
  const params = await searchParams;
  const resources = await listResources(household.id);
  const admin = membership.role === "admin";
  // What removing a shower or machine would take with it, said in the question.
  const notEnded = admin ? await listBookingsNotEnded(household.id, new Date()) : [];
  const back = (typeof params.from === "string" ? cameFrom[params.from] : undefined) ?? { href: "/settings", label: m("Household") };
  const open = typeof params.open === "string" ? params.open : undefined;

  return (
    <main className="mx-auto flex w-full max-w-md flex-col lg:max-w-3xl lg:pt-6">
      <TabHeader art="people" name={t("Booking rules")} eyebrow={household.name} back={back}>
        {t("Booking rules")}
      </TabHeader>

      <div className="flex flex-col gap-8 p-6">
        <p className="text-ink-soft">
          {admin
            ? t("Tap a shower or machine to change it. When a change means upcoming bookings no longer fit, you are told how many before anything is saved.")
            : t("Only an admin can change these.")}
        </p>

      {groups.map((group) => {
        const mine = resources.filter((resource) => resource.kind === group.kind);
        const rule = kindRule(mine, group.kind);
        const inUse = mine.some((resource) => resource.enabled);
        return (
          <section key={group.kind} aria-labelledby={`${group.kind}-heading`} className="flex flex-col gap-2" data-testid={`group-${group.kind}`}>
            <div className={`flex items-center justify-between gap-3 rounded-2xl px-5 py-3 ${group.band}`}>
              <h2 id={`${group.kind}-heading`} className="type-display text-3xl">
                {group.title}
              </h2>
              <RoomArt room={group.art} className="size-10 shrink-0" />
            </div>
            {admin ? (
              <>
                {/* One rule for the whole kind, shown once, above the ones it applies to. */}
                {rule && inUse ? (
                  <KindRuleForm kind={group.kind} rule={rule} scope={t(group.scope)} action={updateKindRuleAction.bind(null, group.kind)} />
                ) : null}
                <div className="flex flex-col">
                  {mine.map((resource) => {
                    const going = notEnded.filter((row) => row.resourceId === resource.id);
                    return (
                      <ResourceForm
                        key={resource.id}
                        resource={{
                          id: resource.id,
                          kind: resource.kind,
                          name: resource.name,
                          enabled: resource.enabled,
                          slotMinutes: resource.slotMinutes,
                          opensAt: resource.opensAt,
                          closesAt: resource.closesAt,
                          bookAheadDays: resource.bookAheadDays,
                        }}
                        open={resource.id === open}
                        slotLengths={SLOT_LENGTHS}
                        action={updateResourceAction.bind(null, resource.id)}
                        // The last one of a kind stays: it can be switched off, not removed.
                        // The number in the question goes along, so it is only removed if that still holds.
                        remove={
                          mine.length > 1
                            ? {
                                action: removeResourceAction.bind(null, resource.id, going.length),
                                question:
                                  going.length === 0
                                    ? t`Remove ${resource.name}? It has no upcoming bookings.`
                                    : going.length === 1
                                      ? t`Remove ${resource.name} and cancel its 1 upcoming booking (${going[0].name})?`
                                      : t`Remove ${resource.name} and cancel its ${going.length} upcoming bookings (${whose(going)})?`,
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
                {/* A second one is only worth adding once the first is in use. */}
                {inUse ? (
                  <div className="pt-1" data-testid={`add-${group.kind}`}>
                    <ActionButton align="start" doneLabel={t("Added, with the same rules.")} action={addResourceAction.bind(null, group.kind)}>
                      {t`+ Add another ${group.one}`}
                    </ActionButton>
                  </div>
                ) : null}
              </>
            ) : (
              <ul className="flex flex-col">
                {mine
                  .filter((resource) => resource.enabled)
                  .map((resource) => (
                    <li key={resource.id} className="flex flex-col border-b-2 border-ink/15 py-3">
                      <span className="text-lg font-semibold">{resource.name}</span>
                      <span className="text-ink-soft">
                        {t`${describeSlotLength(resource.slotMinutes, t)} slots from ${clockLabel(resource.opensAt)} to ${clockLabel(resource.closesAt)}`}
                      </span>
                    </li>
                  ))}
                {rule && inUse ? (
                  <li className="flex flex-col py-3" data-testid={`rule-${group.kind}`}>
                    <span className="font-semibold">{t(group.scope)}</span>
                    <span className="text-ink-soft">
                      {rule.allowBackToBack
                        ? rule.maxPerDay === 1
                          ? t("1 slot a day. Two in a row is allowed.")
                          : t`Up to ${rule.maxPerDay} slots a day. Two in a row is allowed.`
                        : rule.maxPerDay === 1
                          ? t("1 slot a day.")
                          : t`Up to ${rule.maxPerDay} slots a day, not two in a row.`}
                    </span>
                  </li>
                ) : null}
                {!inUse ? <li className="py-3 text-ink-soft">{t("None in this home.")}</li> : null}
              </ul>
            )}
          </section>
        );
      })}
      </div>
    </main>
  );
}
