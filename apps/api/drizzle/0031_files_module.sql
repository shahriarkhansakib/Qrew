CREATE TABLE "file_stage_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"from_stage_id" uuid,
	"from_stage_name" text,
	"to_stage_id" uuid NOT NULL,
	"to_stage_name" text NOT NULL,
	"moved_by" uuid,
	"note" text,
	"fields_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_stage_required_fields" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"stage_id" uuid NOT NULL,
	"field_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_stage_required_fields_stage_key_uq" UNIQUE("tenant_id","office_id","stage_id","field_key")
);
--> statement-breakpoint
CREATE TABLE "file_stage_transitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"from_stage_id" uuid NOT NULL,
	"to_stage_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_stage_transitions_pair_uq" UNIQUE("tenant_id","office_id","from_stage_id","to_stage_id"),
	CONSTRAINT "file_stage_transitions_not_self_check" CHECK ("file_stage_transitions"."from_stage_id" <> "file_stage_transitions"."to_stage_id")
);
--> statement-breakpoint
CREATE TABLE "file_stages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"position" integer DEFAULT 0 NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_stages_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "file_stages_position_check" CHECK ("file_stages"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ops_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"display_number" text NOT NULL,
	"title" text NOT NULL,
	"client_id" uuid,
	"stage_id" uuid NOT NULL,
	"lifecycle" text DEFAULT 'open' NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_files_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "ops_files_office_display_number_uq" UNIQUE("tenant_id","office_id","display_number")
);
--> statement-breakpoint
ALTER TABLE "file_stage_history" ADD CONSTRAINT "file_stage_history_file_fk" FOREIGN KEY ("tenant_id","office_id","file_id") REFERENCES "public"."ops_files"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stage_history" ADD CONSTRAINT "file_stage_history_from_stage_fk" FOREIGN KEY ("tenant_id","office_id","from_stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stage_history" ADD CONSTRAINT "file_stage_history_to_stage_fk" FOREIGN KEY ("tenant_id","office_id","to_stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stage_required_fields" ADD CONSTRAINT "file_stage_required_fields_stage_fk" FOREIGN KEY ("tenant_id","office_id","stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stage_transitions" ADD CONSTRAINT "file_stage_transitions_from_fk" FOREIGN KEY ("tenant_id","office_id","from_stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stage_transitions" ADD CONSTRAINT "file_stage_transitions_to_fk" FOREIGN KEY ("tenant_id","office_id","to_stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_stages" ADD CONSTRAINT "file_stages_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_files" ADD CONSTRAINT "ops_files_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_files" ADD CONSTRAINT "ops_files_client_fk" FOREIGN KEY ("tenant_id","office_id","client_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops_files" ADD CONSTRAINT "ops_files_stage_fk" FOREIGN KEY ("tenant_id","office_id","stage_id") REFERENCES "public"."file_stages"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_stage_history_file_idx" ON "file_stage_history" USING btree ("tenant_id","office_id","file_id","moved_at","id");--> statement-breakpoint
CREATE INDEX "file_stage_required_fields_stage_idx" ON "file_stage_required_fields" USING btree ("tenant_id","office_id","stage_id");--> statement-breakpoint
CREATE UNIQUE INDEX "file_stages_active_key_uq" ON "file_stages" USING btree ("office_id","key") WHERE "file_stages"."retired_at" IS NULL;--> statement-breakpoint
CREATE INDEX "file_stages_office_position_idx" ON "file_stages" USING btree ("tenant_id","office_id","position","id");--> statement-breakpoint
CREATE INDEX "ops_files_office_lifecycle_idx" ON "ops_files" USING btree ("tenant_id","office_id","lifecycle","archived_at","id");--> statement-breakpoint
CREATE INDEX "ops_files_office_stage_idx" ON "ops_files" USING btree ("tenant_id","office_id","stage_id");--> statement-breakpoint
CREATE INDEX "ops_files_office_client_idx" ON "ops_files" USING btree ("tenant_id","office_id","client_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_file_fk" FOREIGN KEY ("tenant_id","office_id","file_id") REFERENCES "public"."ops_files"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_file_fk" FOREIGN KEY ("tenant_id","office_id","file_id") REFERENCES "public"."ops_files"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_file_fk" FOREIGN KEY ("tenant_id","office_id","file_id") REFERENCES "public"."ops_files"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;