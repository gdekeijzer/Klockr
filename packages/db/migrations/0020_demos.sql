CREATE TABLE "demos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"customer" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"day_starts_at" timestamp (3) with time zone NOT NULL,
	"opened_at" timestamp (3) with time zone,
	"last_opened_at" timestamp (3) with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"ids" jsonb NOT NULL,
	CONSTRAINT "demos_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
ALTER TABLE "demos" ADD CONSTRAINT "demos_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demos_created_idx" ON "demos" USING btree ("created_at");