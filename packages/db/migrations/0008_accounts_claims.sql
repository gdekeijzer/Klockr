CREATE TABLE "account_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "account_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"last_login_at" timestamp (3) with time zone,
	CONSTRAINT "accounts_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "email_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"recipient" text NOT NULL,
	"subject" text NOT NULL,
	"body" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"sent_at" timestamp (3) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "magic_link_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"return_to" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	CONSTRAINT "magic_link_challenges_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "access_grants" DROP CONSTRAINT "access_grants_kind_check";--> statement-breakpoint
ALTER TABLE "shows" DROP CONSTRAINT "shows_ownership_check";--> statement-breakpoint
ALTER TABLE "access_grants" ALTER COLUMN "token_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shows" ALTER COLUMN "expires_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "access_grants" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "access_grants" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "ownership" text DEFAULT 'anonymous' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "claimed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "shows" ADD COLUMN "claimed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "account_sessions" ADD CONSTRAINT "account_sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_sessions_account_idx" ON "account_sessions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "email_outbox_pending_idx" ON "email_outbox" USING btree ("next_attempt_at") WHERE "email_outbox"."sent_at" is null;--> statement-breakpoint
CREATE INDEX "magic_link_challenges_email_created_idx" ON "magic_link_challenges" USING btree ("email","created_at");--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_grants_account_idx" ON "access_grants" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_member_check" CHECK (("access_grants"."kind" = 'member') = ("access_grants"."account_id" is not null and "access_grants"."role" is not null and "access_grants"."token_hash" is null));--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_role_check" CHECK ("access_grants"."role" is null or "access_grants"."role" in ('owner', 'master', 'operator', 'viewer'));--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_kind_check" CHECK ("access_grants"."kind" in ('anonymous_owner', 'anonymous_event_owner', 'board_share', 'member'));--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_ownership_check" CHECK ("events"."ownership" in ('anonymous', 'account'));--> statement-breakpoint
ALTER TABLE "shows" ADD CONSTRAINT "shows_expiry_check" CHECK (("shows"."ownership" = 'anonymous') = ("shows"."expires_at" is not null));--> statement-breakpoint
ALTER TABLE "shows" ADD CONSTRAINT "shows_ownership_check" CHECK ("shows"."ownership" in ('anonymous', 'account'));