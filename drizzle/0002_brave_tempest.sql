CREATE TABLE "user_credits" (
	"user_id" text PRIMARY KEY NOT NULL,
	"daily_limit" integer DEFAULT 30 NOT NULL,
	"credits_used_today" integer DEFAULT 0 NOT NULL,
	"usage_date" text NOT NULL,
	"is_unlimited" boolean DEFAULT false NOT NULL,
	"total_credits_used" integer DEFAULT 0 NOT NULL,
	"recent_usage_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_credits" ADD CONSTRAINT "user_credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;