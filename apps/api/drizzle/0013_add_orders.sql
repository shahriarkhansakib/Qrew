CREATE TABLE "idempotency_keys" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("office_id","key")
);
--> statement-breakpoint
CREATE TABLE "order_counters" (
	"office_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"last_number" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"sku" text NOT NULL,
	"options" jsonb NOT NULL,
	"fields_snapshot" jsonb NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"line_total_minor" bigint NOT NULL,
	CONSTRAINT "order_items_quantity_check" CHECK ("order_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"customer_id" uuid NOT NULL,
	"customer_name" text NOT NULL,
	"customer_phone" text,
	"shipping_address" text,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"discount_minor" bigint NOT NULL,
	"delivery_fee_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	CONSTRAINT "orders_tenant_office_id_uq" UNIQUE("tenant_id","office_id","id"),
	CONSTRAINT "orders_amounts_check" CHECK ("orders"."discount_minor" >= 0 AND "orders"."delivery_fee_minor" >= 0 AND "orders"."discount_minor" <= "orders"."subtotal_minor" AND "orders"."total_minor" = "orders"."subtotal_minor" - "orders"."discount_minor" + "orders"."delivery_fee_minor")
);
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_counters" ADD CONSTRAINT "order_counters_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_fk" FOREIGN KEY ("tenant_id","office_id","order_id") REFERENCES "public"."orders"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_fk" FOREIGN KEY ("tenant_id","office_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","office_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("tenant_id","office_id","customer_id") REFERENCES "public"."customers"("tenant_id","office_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_items_order_variant_uq" ON "order_items" USING btree ("order_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_office_number_uq" ON "orders" USING btree ("office_id","number");--> statement-breakpoint
CREATE INDEX "orders_office_status_idx" ON "orders" USING btree ("tenant_id","office_id","status","number");--> statement-breakpoint
CREATE INDEX "orders_office_customer_idx" ON "orders" USING btree ("tenant_id","office_id","customer_id");--> statement-breakpoint
CREATE INDEX "orders_office_created_idx" ON "orders" USING btree ("tenant_id","office_id","created_at");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_order_fk" FOREIGN KEY ("tenant_id","office_id","order_id") REFERENCES "public"."orders"("tenant_id","office_id","id") ON DELETE cascade ON UPDATE no action;