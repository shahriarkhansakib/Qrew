CREATE TABLE "field_definitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "office_modules" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"enabled_by" uuid,
	CONSTRAINT "office_modules_pk" PRIMARY KEY("office_id","module_key")
);
--> statement-breakpoint
ALTER TABLE "field_definitions" ADD CONSTRAINT "field_definitions_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_modules" ADD CONSTRAINT "office_modules_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "field_definitions_active_key_uq" ON "field_definitions" USING btree ("office_id","entity","key") WHERE "field_definitions"."retired_at" IS NULL;--> statement-breakpoint
CREATE INDEX "field_definitions_tenant_office_idx" ON "field_definitions" USING btree ("tenant_id","office_id");--> statement-breakpoint
CREATE INDEX "office_modules_tenant_office_idx" ON "office_modules" USING btree ("tenant_id","office_id");