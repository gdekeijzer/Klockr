ALTER TABLE "events" DROP CONSTRAINT "events_deleted_anonymous_check";--> statement-breakpoint
ALTER TABLE "shows" DROP CONSTRAINT "shows_deleted_anonymous_check";--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "deletion" jsonb;