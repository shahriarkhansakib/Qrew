CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "expense_categories_office_token_uq" UNIQUE("office_id","token")
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"number" text NOT NULL,
	"wallet_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"description" text NOT NULL,
	"spent_on" date NOT NULL,
	"file_id" uuid,
	"client_id" uuid,
	"status" text DEFAULT 'recorded' NOT NULL,
	"void_reason" text,
	"voided_by" uuid,
	"voided_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "expenses_amount_check" CHECK ("expenses"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "requisition_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"step" integer DEFAULT 1 NOT NULL,
	"decision" text NOT NULL,
	"decided_by" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requisition_decisions_step_uq" UNIQUE("requisition_id","step")
);
--> statement-breakpoint
CREATE TABLE "requisitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"number" text NOT NULL,
	"wallet_id" uuid NOT NULL,
	"file_id" uuid,
	"requested_by" uuid,
	"requested_amount_minor" bigint NOT NULL,
	"approved_amount_minor" bigint,
	"purpose" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"disbursed_by" uuid,
	"disbursed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requisitions_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "requisitions_amount_check" CHECK ("requisitions"."requested_amount_minor" > 0),
	CONSTRAINT "requisitions_approved_amount_check" CHECK ("requisitions"."approved_amount_minor" IS NULL OR "requisitions"."approved_amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "wallet_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"wallet_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"balance_after_minor" bigint NOT NULL,
	"requisition_id" uuid,
	"expense_id" uuid,
	"reason" text,
	"note" text,
	"performed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_transactions_amount_check" CHECK ("wallet_transactions"."amount_minor" <> 0)
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"owner_membership_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallets_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id")
);
--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_wallet_fk" FOREIGN KEY ("tenant_id","office_id","wallet_id") REFERENCES "public"."wallets"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_fk" FOREIGN KEY ("tenant_id","office_id","category_id") REFERENCES "public"."expense_categories"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_client_fk" FOREIGN KEY ("tenant_id","office_id","client_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisition_decisions" ADD CONSTRAINT "requisition_decisions_requisition_fk" FOREIGN KEY ("tenant_id","office_id","requisition_id") REFERENCES "public"."requisitions"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_wallet_fk" FOREIGN KEY ("tenant_id","office_id","wallet_id") REFERENCES "public"."wallets"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_wallet_fk" FOREIGN KEY ("tenant_id","office_id","wallet_id") REFERENCES "public"."wallets"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_requisition_fk" FOREIGN KEY ("tenant_id","office_id","requisition_id") REFERENCES "public"."requisitions"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_expense_fk" FOREIGN KEY ("tenant_id","office_id","expense_id") REFERENCES "public"."expenses"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_wallet_idx" ON "expenses" USING btree ("office_id","wallet_id","id");--> statement-breakpoint
CREATE INDEX "expenses_file_idx" ON "expenses" USING btree ("office_id","file_id","spent_on");--> statement-breakpoint
CREATE INDEX "expenses_number_idx" ON "expenses" USING btree ("office_id","number");--> statement-breakpoint
CREATE INDEX "expenses_client_idx" ON "expenses" USING btree ("office_id","client_id");--> statement-breakpoint
CREATE INDEX "expenses_category_idx" ON "expenses" USING btree ("office_id","category_id");--> statement-breakpoint
CREATE INDEX "requisitions_office_status_idx" ON "requisitions" USING btree ("office_id","status","id");--> statement-breakpoint
CREATE INDEX "requisitions_wallet_idx" ON "requisitions" USING btree ("wallet_id","id");--> statement-breakpoint
CREATE INDEX "requisitions_file_idx" ON "requisitions" USING btree ("office_id","file_id");--> statement-breakpoint
CREATE INDEX "requisitions_number_idx" ON "requisitions" USING btree ("office_id","number");--> statement-breakpoint
CREATE INDEX "wallet_transactions_wallet_idx" ON "wallet_transactions" USING btree ("office_id","wallet_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_transactions_disbursement_uq" ON "wallet_transactions" USING btree ("requisition_id") WHERE "wallet_transactions"."kind" = 'disbursement';--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_transactions_expense_kind_uq" ON "wallet_transactions" USING btree ("expense_id","kind") WHERE "wallet_transactions"."kind" IN ('expense', 'expense_void');--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_office_owner_uq" ON "wallets" USING btree ("office_id","owner_membership_id");