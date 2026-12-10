ALTER TABLE "platform_staff" ADD COLUMN "code_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "code_locked_until" timestamp (3) with time zone;