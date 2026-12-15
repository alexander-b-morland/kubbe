-- The daily cap and "two in a row" are one rule per household and kind (all showers; all
-- washing machines; all dryers). The app reads it from the first one created of the
-- kind and writes it to all of them. This makes existing rows agree with that: every
-- shower, washer and dryer takes the values of the first one created of its kind.
-- Data only: no column, table or constraint changes, and nothing is deleted.
UPDATE "resource" AS r
SET "max_per_day" = f."max_per_day",
    "allow_back_to_back" = f."allow_back_to_back"
FROM (
  SELECT DISTINCT ON ("household_id", "kind")
    "household_id", "kind", "max_per_day", "allow_back_to_back"
  FROM "resource"
  ORDER BY "household_id", "kind", "created_at", "id"
) AS f
WHERE r."household_id" = f."household_id"
  AND r."kind" = f."kind"
  AND (r."max_per_day" <> f."max_per_day" OR r."allow_back_to_back" <> f."allow_back_to_back");
