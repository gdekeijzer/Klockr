CREATE TABLE "member_invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"show_id" uuid,
	"event_id" uuid,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"accepted_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "member_invitations_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "member_invitations_scope_check" CHECK (("member_invitations"."show_id" is null) <> ("member_invitations"."event_id" is null)),
	CONSTRAINT "member_invitations_role_check" CHECK ("member_invitations"."role" in ('owner', 'master', 'operator', 'viewer'))
);
--> statement-breakpoint
ALTER TABLE "access_grants" DROP CONSTRAINT "access_grants_kind_check";--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_show_id_shows_id_fk" FOREIGN KEY ("show_id") REFERENCES "public"."shows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_invitations" ADD CONSTRAINT "member_invitations_invited_by_accounts_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_invitations_show_idx" ON "member_invitations" USING btree ("show_id");--> statement-breakpoint
CREATE INDEX "member_invitations_event_idx" ON "member_invitations" USING btree ("event_id");--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_role_link_check" CHECK ("access_grants"."kind" <> 'role_link' or ("access_grants"."role" is not null and "access_grants"."token_hash" is not null and "access_grants"."expires_at" is not null));--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_kind_check" CHECK ("access_grants"."kind" in ('anonymous_owner', 'anonymous_event_owner', 'board_share', 'member', 'role_link'));