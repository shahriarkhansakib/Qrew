CREATE TABLE "invoice_number_series" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text DEFAULT '' NOT NULL,
	"reset_period" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_number_series_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "invoice_number_series_reset_check" CHECK ("invoice_number_series"."reset_period" IN ('never', 'yearly', 'monthly'))
);
--> statement-breakpoint
DROP INDEX "invoice_templates_office_kind_default_uq";--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD COLUMN "document_type" text DEFAULT 'bill' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD COLUMN "number_series_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "document_type" text DEFAULT 'bill' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "in_office_currency" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "due_days" integer;--> statement-breakpoint
ALTER TABLE "invoice_number_series" ADD CONSTRAINT "invoice_number_series_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_number_series_office_name_uq" ON "invoice_number_series" USING btree ("office_id",lower("name"));--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD CONSTRAINT "invoice_templates_series_fk" FOREIGN KEY ("tenant_id","office_id","number_series_id") REFERENCES "public"."invoice_number_series"("tenant_id","office_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_templates_office_kind_type_default_uq" ON "invoice_templates" USING btree ("office_id","kind","document_type") WHERE "invoice_templates"."is_default";--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_currency_check" CHECK ("ledger_entries"."currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_currency_check" CHECK ("payments"."currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "invoice_templates" ADD CONSTRAINT "invoice_templates_document_type_check" CHECK ("invoice_templates"."document_type" IN ('bill', 'estimate'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_document_type_check" CHECK ("invoices"."document_type" IN ('bill', 'estimate'));