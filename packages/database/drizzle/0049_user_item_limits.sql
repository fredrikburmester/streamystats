CREATE TABLE "user_item_limits" (
	"server_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"limits" jsonb NOT NULL,
	"items_synced_at" timestamp with time zone,
	CONSTRAINT "user_item_limits_server_id_user_id_pk" PRIMARY KEY("server_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "user_visible_items" (
	"server_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	CONSTRAINT "user_visible_items_server_id_user_id_item_id_pk" PRIMARY KEY("server_id","user_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "user_item_limits" ADD CONSTRAINT "user_item_limits_users_server_fk" FOREIGN KEY ("server_id","user_id") REFERENCES "public"."users"("server_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_visible_items" ADD CONSTRAINT "user_visible_items_user_item_limits_fk" FOREIGN KEY ("server_id","user_id") REFERENCES "public"."user_item_limits"("server_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_visible_items" ADD CONSTRAINT "user_visible_items_items_server_fk" FOREIGN KEY ("server_id","item_id") REFERENCES "public"."items"("server_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_visible_items_item_idx" ON "user_visible_items" USING btree ("server_id","item_id");