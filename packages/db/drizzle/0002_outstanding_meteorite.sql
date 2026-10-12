CREATE TABLE "ingested_items" (
	"user_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"external_id" text NOT NULL,
	"outcome" text NOT NULL,
	"proposed" integer DEFAULT 0 NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingested_items_user_id_source_key_external_id_pk" PRIMARY KEY("user_id","source_key","external_id")
);
--> statement-breakpoint
ALTER TABLE "ingested_items" ADD CONSTRAINT "ingested_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;