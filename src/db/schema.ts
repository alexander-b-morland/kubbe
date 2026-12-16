import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------
// Auth tables. Their shape is dictated by Better Auth; do not rename the keys.
// ---------------------------------------------------------------------------

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable(
  "session",
  {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
}, (table) => [index("session_user_idx").on(table.userId)]);

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [index("account_user_idx").on(table.userId)]);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Households. Everything a user does happens inside exactly one household.
// ---------------------------------------------------------------------------

export const household = pgTable("household", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Short code roommates type in to join. An admin can replace it. */
  joinCode: text("join_code").notNull().unique(),
  /** IANA zone name. All slot maths happens in this zone. */
  timeZone: text("time_zone").notNull().default("Europe/Oslo"),
  /** The areas this household uses, shower and cleaning included. See src/lib/extras.ts. */
  extras: text("extras")
    .array()
    .notNull()
    .default(sql`'{shower,laundry,cleaning,dinner,happenings,shopping,expenses,board}'::text[]`),
  /** What an amount of money is followed by: "kr". */
  currency: text("currency").notNull().default("kr"),
  /** Debts shown as the fewest payments across the whole household, instead of pair by pair. */
  simplifyDebts: boolean("simplify_debts").notNull().default(false),
  createdBy: text("created_by")
    .notNull()
    .references(() => user.id),
  createdAt: createdAt(),
});

export const memberRole = pgEnum("member_role", ["admin", "member"]);

export const membership = pgTable(
  "membership",
  {
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: memberRole("role").notNull().default("member"),
    /** The colour this person shows up with in the household. */
    colour: text("colour").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.householdId, table.userId] }),
    // One household per person for now. Drop this index to allow several.
    uniqueIndex("membership_one_household_per_user").on(table.userId),
  ],
);

// ---------------------------------------------------------------------------
// Booking. A resource is one bookable thing (a shower, a washing machine).
// Slots are never stored: they are worked out from the resource's settings.
// ---------------------------------------------------------------------------

export const resourceKind = pgEnum("resource_kind", ["shower", "washer", "dryer"]);

export const resource = pgTable(
  "resource",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    kind: resourceKind("kind").notNull(),
    name: text("name").notNull(),
    /** A household can switch a resource off, for example when it has no dryer. */
    enabled: boolean("enabled").notNull().default(true),
    slotMinutes: integer("slot_minutes").notNull(),
    /** Bookable hours as minutes after midnight, in the household's time zone. */
    opensAt: integer("opens_at").notNull(),
    closesAt: integer("closes_at").notNull(),
    maxPerDay: integer("max_per_day").notNull(),
    allowBackToBack: boolean("allow_back_to_back").notNull().default(false),
    /** How many days ahead a slot can be booked. 0 means today only. */
    bookAheadDays: integer("book_ahead_days").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("resource_household_idx").on(table.householdId)],
);

export const booking = pgTable(
  "booking",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    resourceId: uuid("resource_id")
      .notNull()
      .references(() => resource.id, { onDelete: "cascade" }),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  // The migration also adds an exclusion constraint, booking_no_overlap, which
  // makes the database refuse two bookings of one resource that overlap in time.
  (table) => [
    index("booking_resource_time_idx").on(table.resourceId, table.startsAt),
    index("booking_user_idx").on(table.userId, table.endsAt),
    index("booking_household_idx").on(table.householdId),
  ],
);

// ---------------------------------------------------------------------------
// Cleaning. A room has a rhythm; whose turn it is follows from that and from the
// order people joined (see src/lib/cleaning/rota.ts). Only exceptions are stored.
// ---------------------------------------------------------------------------

export const cleaningArea = pgTable(
  "cleaning_area",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    intervalDays: integer("interval_days").notNull(),
    /** A rough guide for whoever's turn it is. */
    estimateMinutes: integer("estimate_minutes").notNull(),
    /** First day of the first period, YYYY-MM-DD in the household's zone. */
    startDay: text("start_day").notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("cleaning_area_household_idx").on(table.householdId)],
);

/** A period of a room that somebody cleaned. */
export const cleaningDone = pgTable(
  "cleaning_done",
  {
    areaId: uuid("area_id")
      .notNull()
      .references(() => cleaningArea.id, { onDelete: "cascade" }),
    period: integer("period").notNull(),
    doneBy: text("done_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    doneAt: timestamp("done_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.areaId, table.period] })],
);

/**
 * A period of a room that belongs to a named person instead of whoever the rotation
 * gives. Either somebody took the turn over, or the turn was pinned: when people move
 * in or out, or a room is removed, the rotation shifts, and the turns already under
 * way are pinned first so nobody's current turn changes under them.
 */
export const cleaningTakeover = pgTable(
  "cleaning_takeover",
  {
    areaId: uuid("area_id")
      .notNull()
      .references(() => cleaningArea.id, { onDelete: "cascade" }),
    period: integer("period").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    pinned: boolean("pinned").notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.areaId, table.period] })],
);

// ---------------------------------------------------------------------------
// Rate limiting. One row per thing being counted, for example sign-ins for one
// email address. See src/lib/rate-limit.ts.
// ---------------------------------------------------------------------------

export const rateLimit = pgTable("rate_limit", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetsAt: timestamp("resets_at", { withTimezone: true }).notNull(),
});

// ---------------------------------------------------------------------------
// Profiles. One per person, wherever they live.
// ---------------------------------------------------------------------------

export const profile = pgTable("profile", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** One of the drawn avatars in src/components/avatar. */
  avatar: text("avatar").notNull().default("trout"),
  bio: text("bio").notNull().default(""),
  /** What this person would rather not eat. Used when suggesting dinners. */
  avoids: text("avoids").notNull().default(""),
  /** What would make this person ill. Shown loudly to whoever cooks, before the preferences. */
  allergies: text("allergies").notNull().default(""),
  /** Answers to the fun questions, by question key. */
  answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
  /** The language this person reads the app in: "en" or "nb". */
  locale: text("locale").notNull().default("en"),
  /** Which reminders this person wants, on the phones and computers they switched them on for. */
  remindDinners: boolean("remind_dinners").notNull().default(true),
  remindCleaning: boolean("remind_cleaning").notNull().default(true),
});

// ---------------------------------------------------------------------------
// Noticeboard. A note is free text. A note can also be a to-do, for one person
// or for anyone, which gets ticked off.
// ---------------------------------------------------------------------------

export const note = pgTable(
  "note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    authorId: text("author_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    isTask: boolean("is_task").notNull().default(false),
    /** Who the to-do is for. Null means anyone. */
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneBy: text("done_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [index("note_household_idx").on(table.householdId, table.createdAt)],
);

/** A thumbs-up on a note. One per person per note. */
export const noteReaction = pgTable(
  "note_reaction",
  {
    noteId: uuid("note_id")
      .notNull()
      .references(() => note.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.noteId, table.userId] })],
);

/**
 * Someone an admin removed from a household. The start screen tells them why they
 * landed there, until they start or join another.
 */
export const removalNotice = pgTable("removal_notice", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  householdName: text("household_name").notNull(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Money. An expense is paid by one person and shared between some. A settlement
// (one person paying another back) is an expense whose only share is the receiver's.
// Amounts are whole minor units (øre, cents), never fractions.
// ---------------------------------------------------------------------------

export const expense = pgTable(
  "expense",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    paidBy: text("paid_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    description: text("description").notNull(),
    isSettlement: boolean("is_settlement").notNull().default(false),
    /** Who entered it. They can change or remove it, as can whoever paid and an admin. */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    /** Who last changed it, and when. Null until someone does. */
    updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    /**
     * For a repayment: "pending" until the person owed confirms it, "confirmed", or
     * "disputed" (it never arrived, so it does not count). The default is "confirmed",
     * which is what every row written before this column existed reads as. A pending one
     * counts as confirmed once it is old enough: see repaymentState in src/lib/money.ts.
     */
    repaymentState: text("repayment_state").notNull().default("confirmed"),
    /** Who confirmed or disputed a repayment, and when. */
    answeredBy: text("answered_by").references(() => user.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
  },
  (table) => [index("expense_household_idx").on(table.householdId, table.createdAt)],
);

/**
 * What happened to the money, one row per change: an expense added, changed or removed,
 * a repayment recorded, confirmed, disputed or removed. Rows are only ever added, and
 * they outlive the expense they are about (no foreign key to it on purpose). Written by
 * recordMoneyEvent in src/lib/expenses.ts, and nowhere else.
 */
export const expenseEvent = pgTable(
  "expense_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    expenseId: uuid("expense_id").notNull(),
    /** "added" | "changed" | "removed" | "repaid" | "confirmed" | "disputed". */
    kind: text("kind").notNull(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    /** The expense as it was before and after: see MoneySnapshot in src/lib/money.ts. */
    before: jsonb("before"),
    after: jsonb("after"),
    /** Everyone whose money this touches, other than whoever did it. */
    affected: text("affected").array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (table) => [index("expense_event_household_idx").on(table.householdId, table.createdAt)],
);

/**
 * Someone who used to live in a household. Kept so that a debt with them still carries
 * their name, and so that they can still see what they owe and are owed there.
 */
export const formerMember = pgTable(
  "former_member",
  {
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    colour: text("colour").notNull(),
    avatar: text("avatar"),
    leftAt: timestamp("left_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.householdId, table.userId] }), index("former_member_user_idx").on(table.userId)],
);

export const expenseShare = pgTable(
  "expense_share",
  {
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expense.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
  },
  (table) => [primaryKey({ columns: [table.expenseId, table.userId] })],
);

// ---------------------------------------------------------------------------
// Happenings. Something social, with who is in.
// ---------------------------------------------------------------------------

export const happening = pgTable(
  "happening",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    place: text("place").notNull().default(""),
    details: text("details").notNull().default(""),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [index("happening_household_idx").on(table.householdId, table.startsAt)],
);

export const happeningReply = pgTable(
  "happening_reply",
  {
    happeningId: uuid("happening_id")
      .notNull()
      .references(() => happening.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    going: boolean("going").notNull(),
  },
  (table) => [primaryKey({ columns: [table.happeningId, table.userId] })],
);

// ---------------------------------------------------------------------------
// Dinners. A dinner is on one day. Roommates say whether they are in, suggest
// dishes, vote, and volunteer to cook and to clean up. Fixed weekdays are rules
// that new dinners are made from.
// ---------------------------------------------------------------------------

export const dinnerRule = pgTable(
  "dinner_rule",
  {
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    /** 1 is Monday, 7 is Sunday. */
    weekday: integer("weekday").notNull(),
    /** Minutes after midnight in the household's zone. */
    time: integer("time").notNull(),
  },
  (table) => [primaryKey({ columns: [table.householdId, table.weekday] })],
);

export const dinner = pgTable(
  "dinner",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    /** YYYY-MM-DD in the household's zone. One dinner a day. */
    day: text("day").notNull(),
    time: integer("time").notNull(),
    cookId: text("cook_id").references(() => user.id, { onDelete: "set null" }),
    cleanerId: text("cleaner_id").references(() => user.id, { onDelete: "set null" }),
    /** The dish that will be cooked, once it is settled. */
    chosenDishId: uuid("chosen_dish_id"),
    /** Who settled it. */
    decidedBy: text("decided_by").references(() => user.id, { onDelete: "set null" }),
    /** A dinner made from a weekday rule that someone then called off. */
    cancelled: boolean("cancelled").notNull().default(false),
    /**
     * Who planned it. Null for a dinner made from a fixed dinner day, and for dinners
     * from before this was kept. Whoever planned it, or an admin, is in charge of it.
     */
    plannedBy: text("planned_by").references(() => user.id, { onDelete: "set null" }),
    /** Who called it off, while it is called off. */
    cancelledBy: text("cancelled_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("dinner_one_per_day").on(table.householdId, table.day)],
);

/**
 * Whether someone is coming to a dinner. Nobody is in until they say so: whoever plans
 * a dinner chooses whether they are in themselves, and the others answer.
 */
export const dinnerReply = pgTable(
  "dinner_reply",
  {
    dinnerId: uuid("dinner_id")
      .notNull()
      .references(() => dinner.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    going: boolean("going").notNull(),
  },
  (table) => [primaryKey({ columns: [table.dinnerId, table.userId] })],
);

/** No longer used: dinners were once opt-out. Kept until its table is dropped in a later migration. */
export const dinnerAbsence = pgTable(
  "dinner_absence",
  {
    dinnerId: uuid("dinner_id")
      .notNull()
      .references(() => dinner.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.dinnerId, table.userId] })],
);

export const dish = pgTable(
  "dish",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dinnerId: uuid("dinner_id")
      .notNull()
      .references(() => dinner.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Who put it up for the vote. */
    suggestedBy: text("suggested_by").references(() => user.id, { onDelete: "set null" }),
    /** The idea came from the suggestions (Claude or the cookbook), and that person picked it. */
    fromHelper: boolean("from_helper").notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [index("dish_dinner_idx").on(table.dinnerId)],
);

export const dishVote = pgTable(
  "dish_vote",
  {
    dishId: uuid("dish_id")
      .notNull()
      .references(() => dish.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.dishId, table.userId] })],
);

export const dishIngredient = pgTable(
  "dish_ingredient",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dishId: uuid("dish_id")
      .notNull()
      .references(() => dish.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** "We already have that": nobody needs to buy it. */
    atHome: boolean("at_home").notNull().default(false),
    /**
     * Who said they will buy it. Kept here as well as on the shopping item, so the
     * promise survives the vote being opened again, when the item leaves the list.
     */
    claimedBy: text("claimed_by").references(() => user.id, { onDelete: "set null" }),
  },
  (table) => [index("dish_ingredient_dish_idx").on(table.dishId)],
);

// ---------------------------------------------------------------------------
// Shopping. One list per household. An item can come from a dinner's chosen dish.
// Someone can say "I'll buy it"; whoever buys it ticks it off; and what was paid
// for a batch of ticked items becomes an expense.
// ---------------------------------------------------------------------------

export const shoppingItem = pgTable(
  "shopping_item",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    /** Who said they will buy it. */
    claimedBy: text("claimed_by").references(() => user.id, { onDelete: "set null" }),
    boughtAt: timestamp("bought_at", { withTimezone: true }),
    boughtBy: text("bought_by").references(() => user.id, { onDelete: "set null" }),
    /** Set once what was paid for it has been logged. */
    expenseId: uuid("expense_id").references(() => expense.id, { onDelete: "set null" }),
    /** Set when the item is an ingredient of a dinner's dish. */
    ingredientId: uuid("ingredient_id").references(() => dishIngredient.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [index("shopping_item_household_idx").on(table.householdId, table.createdAt)],
);

/**
 * A shopping item somebody just took off the list, kept for a short while so "Undo" can
 * put it back exactly as it was: same id, same claim, same tick, same dinner. The row
 * leaves `shopping_item` for real, so nothing that reads the list has to know about
 * removed things. See removeItem and restoreItem in src/lib/shopping.ts.
 */
export const removedShoppingItem = pgTable(
  "removed_shopping_item",
  {
    /** The item's own id. */
    id: uuid("id").primaryKey(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    addedBy: text("added_by").references(() => user.id, { onDelete: "set null" }),
    claimedBy: text("claimed_by").references(() => user.id, { onDelete: "set null" }),
    boughtAt: timestamp("bought_at", { withTimezone: true }),
    boughtBy: text("bought_by").references(() => user.id, { onDelete: "set null" }),
    /** The dinner ingredient it was for. Gone (null) if the dish was changed meanwhile. */
    ingredientId: uuid("ingredient_id").references(() => dishIngredient.id, { onDelete: "set null" }),
    /** Whether it was a dinner's ingredient when it was removed, whatever became of the ingredient. */
    forDinner: boolean("for_dinner").notNull().default(false),
    /** When the item itself was first put on the list. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    removedBy: text("removed_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    removedAt: timestamp("removed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("removed_shopping_item_household_idx").on(table.householdId, table.removedAt)],
);

// ---------------------------------------------------------------------------
// Notices. Something that happened to one person while they were not looking:
// "Kari made you an admin". Home shows the ones not seen yet. See src/lib/notices.ts.
// ---------------------------------------------------------------------------

export const notice = pgTable(
  "notice",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    /** Who it is for. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Who did it. Null once they have deleted their account. */
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    /** One of NOTICE_KINDS. */
    kind: text("kind").notNull(),
    /**
     * The values the sentence needs, strings and numbers only. Kept here, so the
     * sentence still reads right after the thing it is about is gone.
     */
    data: jsonb("data").$type<Record<string, string | number>>().notNull().default({}),
    /** An address in the app that it leads to. */
    href: text("href"),
    createdAt: createdAt(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (table) => [index("notice_user_idx").on(table.userId, table.createdAt)],
);

// ---------------------------------------------------------------------------
// Reminders, sent as web push. See src/lib/push.
// ---------------------------------------------------------------------------

/**
 * One browser on one phone or computer that asked to be reminded. The endpoint is the
 * address the browser's push service gave it: anyone holding it together with the two
 * keys can send to that browser, so none of the three is ever logged or shown.
 */
export const pushSubscription = pgTable(
  "push_subscription",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
    /** The last time the push service took a message for it. */
    lastOkAt: timestamp("last_ok_at", { withTimezone: true }),
  },
  (table) => [index("push_subscription_user_idx").on(table.userId)],
);

/** A reminder that has gone out, so that it never goes out twice. The key says which: "dinner:<id>:cook". */
export const reminderSent = pgTable(
  "reminder_sent",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.key] }), index("reminder_sent_at_idx").on(table.sentAt)],
);

/** One row: when the reminders were last worked out, and how long before that the time before. */
export const reminderRun = pgTable("reminder_run", {
  id: integer("id").primaryKey(),
  ranAt: timestamp("ran_at", { withTimezone: true }).notNull(),
  /** Seconds between the two runs before this one. Null until there have been two. */
  gapSeconds: integer("gap_seconds"),
});

export type Household = typeof household.$inferSelect;
export type Membership = typeof membership.$inferSelect;
export type Resource = typeof resource.$inferSelect;
export type Booking = typeof booking.$inferSelect;
export type CleaningArea = typeof cleaningArea.$inferSelect;
