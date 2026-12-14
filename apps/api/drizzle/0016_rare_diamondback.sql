CREATE TABLE "storefront_channels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"name" text NOT NULL,
	"publishable_key" text NOT NULL,
	"allowed_origins" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_channels_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "storefront_channels_publishable_key_uq" UNIQUE("publishable_key")
);
--> statement-breakpoint
ALTER TABLE "field_definitions" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "source" text DEFAULT 'admin' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "storefront_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "storefront_channels" ADD CONSTRAINT "storefront_channels_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_storefront_channel_fk" FOREIGN KEY ("tenant_id","office_id","storefront_channel_id") REFERENCES "public"."storefront_channels"("tenant_id","office_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Shops onboarded before the Storefront API: show the two product fields the template marks public.
UPDATE "field_definitions" SET "is_public" = true WHERE "entity" = 'product' AND "key" IN ('category', 'description');
