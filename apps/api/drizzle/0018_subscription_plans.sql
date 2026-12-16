CREATE TABLE "subscription_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"tagline" text DEFAULT '' NOT NULL,
	"badge" text DEFAULT '' NOT NULL,
	"accent_color" text,
	"currency" text NOT NULL,
	"monthly_price_minor" bigint NOT NULL,
	"annual_price_minor" bigint NOT NULL,
	"is_popular" boolean DEFAULT false NOT NULL,
	"is_custom" boolean DEFAULT true NOT NULL,
	"audit_retention" text DEFAULT '1 Year' NOT NULL,
	"support_sla" text DEFAULT '4h Priority' NOT NULL,
	"quotas" jsonb NOT NULL,
	"entitlements" jsonb NOT NULL,
	"sort_order" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "plan_key" text DEFAULT 'enterprise' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_key_lower_uq" ON "subscription_plans" USING btree (lower("key"));--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_name_lower_uq" ON "subscription_plans" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_single_popular_uq" ON "subscription_plans" USING btree ("is_popular") WHERE "subscription_plans"."is_popular" = true;--> statement-breakpoint
CREATE INDEX "tenants_plan_key_lower_idx" ON "tenants" USING btree (lower("plan_key"));