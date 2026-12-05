CREATE TABLE "user_ai_configs" (
	"user_id" text PRIMARY KEY NOT NULL,
	"preferences_json" jsonb NOT NULL,
	"encrypted_keys_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_ai_configs" ADD CONSTRAINT "user_ai_configs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;