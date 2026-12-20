CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"applied_minor" bigint,
	"occurred_on" date NOT NULL,
	"reason" text,
	"payment_id" uuid,
	"source_type" text,
	"source_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_sign_check" CHECK (("ledger_entries"."kind" IN ('charge', 'payment_reversal') AND "ledger_entries"."amount_minor" > 0)
        OR ("ledger_entries"."kind" IN ('charge_reversal', 'payment') AND "ledger_entries"."amount_minor" < 0)
        OR ("ledger_entries"."kind" = 'credit_applied' AND "ledger_entries"."amount_minor" = 0)
        OR ("ledger_entries"."kind" = 'adjustment' AND "ledger_entries"."amount_minor" <> 0)),
	CONSTRAINT "ledger_entries_applied_check" CHECK (("ledger_entries"."kind" = 'credit_applied') = ("ledger_entries"."applied_minor" IS NOT NULL AND "ledger_entries"."applied_minor" > 0)),
	CONSTRAINT "ledger_entries_payment_check" CHECK (("ledger_entries"."kind" IN ('payment', 'payment_reversal')) = ("ledger_entries"."payment_id" IS NOT NULL)),
	CONSTRAINT "ledger_entries_reason_check" CHECK ("ledger_entries"."kind" NOT IN ('adjustment', 'payment_reversal') OR "ledger_entries"."reason" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"note" text,
	"status" text DEFAULT 'recorded' NOT NULL,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "payments_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount_minor" > 0),
	CONSTRAINT "payments_void_check" CHECK (("payments"."status" = 'voided') = ("payments"."voided_at" IS NOT NULL AND "payments"."void_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_client_fk" FOREIGN KEY ("tenant_id","office_id","client_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_fk" FOREIGN KEY ("tenant_id","office_id","payment_id") REFERENCES "public"."payments"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_fk" FOREIGN KEY ("tenant_id","office_id","client_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_client_idx" ON "ledger_entries" USING btree ("office_id","client_id","occurred_on","id");--> statement-breakpoint
CREATE INDEX "payments_client_idx" ON "payments" USING btree ("office_id","client_id","id");