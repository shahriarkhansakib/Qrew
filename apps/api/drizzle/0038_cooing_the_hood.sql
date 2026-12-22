ALTER TABLE "invoices" ADD COLUMN "file_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_file_fk" FOREIGN KEY ("tenant_id","office_id","file_id") REFERENCES "public"."ops_files"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoices_file_idx" ON "invoices" USING btree ("office_id","file_id","id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_file_check" CHECK (("invoices"."kind" = 'file') = ("invoices"."file_id" IS NOT NULL));