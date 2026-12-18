CREATE TABLE "office_module_grants" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"granted_by" uuid,
	CONSTRAINT "office_module_grants_pk" PRIMARY KEY("office_id","module_key"),
	CONSTRAINT "office_module_grants_tenant_office_module_uq" UNIQUE("tenant_id","office_id","module_key")
);
--> statement-breakpoint
CREATE TABLE "tenant_module_grants" (
	"tenant_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"granted_by" uuid,
	CONSTRAINT "tenant_module_grants_pk" PRIMARY KEY("tenant_id","module_key")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "allow_module_toggle" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "office_module_grants" ADD CONSTRAINT "office_module_grants_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_module_grants" ADD CONSTRAINT "office_module_grants_tenant_grant_fk" FOREIGN KEY ("tenant_id","module_key") REFERENCES "public"."tenant_module_grants"("tenant_id","module_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_module_grants" ADD CONSTRAINT "tenant_module_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "office_module_grants_tenant_office_idx" ON "office_module_grants" USING btree ("tenant_id","office_id");--> statement-breakpoint
ALTER TABLE "office_modules" ADD CONSTRAINT "office_modules_office_grant_fk" FOREIGN KEY ("tenant_id","office_id","module_key") REFERENCES "public"."office_module_grants"("tenant_id","office_id","module_key") ON DELETE cascade ON UPDATE no action;