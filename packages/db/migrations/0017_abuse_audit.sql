CREATE TABLE "abuse_counters" (
	"day" text NOT NULL,
	"client_hash" text NOT NULL,
	"kind" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "abuse_counters_day_client_hash_kind_pk" PRIMARY KEY("day","client_hash","kind")
);
--> statement-breakpoint
CREATE TABLE "abuse_salts" (
	"day" text PRIMARY KEY NOT NULL,
	"salt" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_events_at_idx" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_events_actor_idx" ON "audit_events" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "audit_events_action_idx" ON "audit_events" USING btree ("action");--> statement-breakpoint
CREATE INDEX "platform_audit_events_action_idx" ON "platform_audit_events" USING btree ("action");--> statement-breakpoint
CREATE INDEX "platform_audit_events_admin_idx" ON "platform_audit_events" USING btree ("admin_account_id");