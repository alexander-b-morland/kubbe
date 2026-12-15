CREATE TABLE "expense_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" text,
	"before" jsonb,
	"after" jsonb,
	"affected" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "former_member" (
	"household_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"colour" text NOT NULL,
	"avatar" text,
	"left_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "former_member_household_id_user_id_pk" PRIMARY KEY("household_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "updated_by" text;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "repayment_state" text DEFAULT 'confirmed' NOT NULL;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "answered_by" text;--> statement-breakpoint
ALTER TABLE "expense" ADD COLUMN "answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "household" ADD COLUMN "simplify_debts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "expense_event" ADD CONSTRAINT "expense_event_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_event" ADD CONSTRAINT "expense_event_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "former_member" ADD CONSTRAINT "former_member_household_id_household_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."household"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "former_member" ADD CONSTRAINT "former_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_event_household_idx" ON "expense_event" USING btree ("household_id","created_at");--> statement-breakpoint
CREATE INDEX "former_member_user_idx" ON "former_member" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_answered_by_user_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;