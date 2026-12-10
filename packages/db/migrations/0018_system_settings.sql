CREATE TABLE "backup_status" (
	"kind" text PRIMARY KEY NOT NULL,
	"last_run_at" timestamp (3) with time zone NOT NULL,
	"last_ok" boolean NOT NULL,
	"last_success_at" timestamp (3) with time zone,
	"file" text,
	"size_bytes" bigint,
	"detail" text
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "worker_heartbeats" ADD COLUMN "mail_transport" text;