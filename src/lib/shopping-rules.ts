// Numbers the shopping list and the dinners both go by. Kept apart from the two
// services so neither has to import the other for them.

/** How many days something ticked off waits to be paid up for. After that it is no longer shown. */
export const BAG_DAYS = 14;

/** How long "Undo" can put back something that was taken off the list. */
export const UNDO_MINUTES = 10;

/** The earliest tick that still counts as waiting to be paid up for. */
export const bagSince = (now: Date) => new Date(now.getTime() - BAG_DAYS * 86_400_000);
