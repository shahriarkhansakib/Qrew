CREATE TABLE "office_module_configs" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "office_module_configs_pk" PRIMARY KEY("office_id","module_key"),
	CONSTRAINT "office_module_configs_version_check" CHECK ("office_module_configs"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tenant_labels" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_labels_version_check" CHECK ("tenant_labels"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "display_number" text;--> statement-breakpoint
ALTER TABLE "office_module_configs" ADD CONSTRAINT "office_module_configs_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_labels" ADD CONSTRAINT "tenant_labels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "office_module_configs_tenant_office_idx" ON "office_module_configs" USING btree ("tenant_id","office_id");