CREATE TABLE "office_module_section_switches" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"sections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "office_module_section_switches_pk" PRIMARY KEY("office_id","module_key"),
	CONSTRAINT "office_module_section_switches_version_check" CHECK ("office_module_section_switches"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "office_module_section_switches" ADD CONSTRAINT "office_module_section_switches_grant_fk" FOREIGN KEY ("tenant_id","office_id","module_key") REFERENCES "public"."office_module_grants"("tenant_id","office_id","module_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "office_module_section_switches_tenant_office_idx" ON "office_module_section_switches" USING btree ("tenant_id","office_id");