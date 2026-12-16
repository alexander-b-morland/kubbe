CREATE TABLE "removed_shopping_item" (
	"id" uuid PRIMARY KEY NOT NULL,
	"household_id" uuid NOT NULL,
	"name" text NOT NULL,
	"added_by" text,
	"claimed_by" text,
	"bought_at" timestamp with time zone,
	"bought_by" text,
	"ingredient_id" uuid,
	"for_dinner" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"removed_by" text NOT NULL,
	"removed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "allergies" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_claimed_by_user_id_fk" FOREIGN KEY ("claimed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_bought_by_user_id_fk" FOREIGN KEY ("bought_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_ingredient_id_dish_ingredient_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."dish_ingredient"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "removed_shopping_item" ADD CONSTRAINT "removed_shopping_item_removed_by_user_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "removed_shopping_item_household_idx" ON "removed_shopping_item" USING btree ("household_id","removed_at");