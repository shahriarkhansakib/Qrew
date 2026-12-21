CREATE TABLE "invoice_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"document" jsonb NOT NULL,
	"computed_snapshot" jsonb NOT NULL,
	"total_minor" bigint NOT NULL,
	"reason" text,
	"author_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_revisions_no_check" CHECK ("invoice_revisions"."revision_no" >= 0),
	CONSTRAINT "invoice_revisions_reason_check" CHECK ("invoice_revisions"."revision_no" = 0 OR "invoice_revisions"."reason" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "invoice_template_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"document" jsonb NOT NULL,
	"note" text,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_template_versions_template_id_uq" UNIQUE("tenant_id","office_id","template_id","id"),
	CONSTRAINT "invoice_template_versions_no_check" CHECK ("invoice_template_versions"."version_no" > 0)
);
--> statement-breakpoint
CREATE TABLE "invoice_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"document" jsonb NOT NULL,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"latest_version_no" integer DEFAULT 0 NOT NULL,
	"numbering" jsonb NOT NULL,
	"default_payment_terms" text,
	"default_due_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_templates_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "invoice_templates_id_kind_uq" UNIQUE("tenant_id","office_id","id","kind"),
	CONSTRAINT "invoice_templates_kind_check" CHECK ("invoice_templates"."kind" IN ('general', 'file', 'order')),
	CONSTRAINT "invoice_templates_status_check" CHECK ("invoice_templates"."status" IN ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"template_id" uuid NOT NULL,
	"template_version_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"draft_number" text NOT NULL,
	"issued_number" text,
	"client_id" uuid,
	"recipient_name" text,
	"document" jsonb NOT NULL,
	"header_values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"computed_snapshot" jsonb,
	"total_minor" bigint DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"exchange_rate" numeric,
	"issue_date" date,
	"due_date" date,
	"payment_terms" text,
	"revision_no" integer DEFAULT 0 NOT NULL,
	"lock_version" integer DEFAULT 0 NOT NULL,
	"void_reason" text,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "invoices_kind_check" CHECK ("invoices"."kind" IN ('general', 'file', 'order')),
	CONSTRAINT "invoices_status_check" CHECK ("invoices"."status" IN ('draft', 'issued', 'void')),
	CONSTRAINT "invoices_recipient_check" CHECK ("invoices"."client_id" IS NULL OR "invoices"."recipient_name" IS NULL),
	CONSTRAINT "invoices_issued_check" CHECK ("invoices"."status" <> 'issued' OR ("invoices"."issued_number" IS NOT NULL AND "invoices"."issue_date" IS NOT NULL AND "invoices"."computed_snapshot" IS NOT NULL)),
	CONSTRAINT "invoices_void_check" CHECK ("invoices"."status" <> 'void' OR ("invoices"."void_reason" IS NOT NULL AND "invoices"."voided_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "invoice_revisions" ADD CONSTRAINT "invoice_revisions_invoice_fk" FOREIGN KEY ("tenant_id","office_id","invoice_id") REFERENCES "public"."invoices"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_template_versions" ADD CONSTRAINT "invoice_template_versions_template_fk" FOREIGN KEY ("tenant_id","office_id","template_id") REFERENCES "public"."invoice_templates"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD CONSTRAINT "invoice_templates_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_template_kind_fk" FOREIGN KEY ("tenant_id","office_id","template_id","kind") REFERENCES "public"."invoice_templates"("tenant_id","office_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_template_version_fk" FOREIGN KEY ("tenant_id","office_id","template_id","template_version_id") REFERENCES "public"."invoice_template_versions"("tenant_id","office_id","template_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_fk" FOREIGN KEY ("tenant_id","office_id","client_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_revisions_invoice_no_uq" ON "invoice_revisions" USING btree ("invoice_id","revision_no");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_template_versions_template_no_uq" ON "invoice_template_versions" USING btree ("template_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_templates_office_code_uq" ON "invoice_templates" USING btree ("office_id",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_templates_office_kind_default_uq" ON "invoice_templates" USING btree ("office_id","kind") WHERE "invoice_templates"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_office_draft_number_uq" ON "invoices" USING btree ("office_id","draft_number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_office_issued_number_uq" ON "invoices" USING btree ("office_id","issued_number");--> statement-breakpoint
CREATE INDEX "invoices_client_idx" ON "invoices" USING btree ("office_id","client_id","id");--> statement-breakpoint
CREATE INDEX "invoices_template_idx" ON "invoices" USING btree ("office_id","template_id","id");