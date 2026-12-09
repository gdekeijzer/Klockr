-- M7 anonymous lifecycle. Existing Events get last_active_at = now(): a fresh grace period, never an
-- immediate cleanup of data that existed before this migration.

ALTER TABLE "events" ADD COLUMN "last_active_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "shows_deleted_at_idx" ON "shows" USING btree ("deleted_at");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_deleted_anonymous_check" CHECK ("events"."deleted_at" is null or "events"."ownership" = 'anonymous');--> statement-breakpoint
ALTER TABLE "shows" ADD CONSTRAINT "shows_deleted_anonymous_check" CHECK ("shows"."deleted_at" is null or "shows"."ownership" = 'anonymous');