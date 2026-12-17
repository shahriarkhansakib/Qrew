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
CREATE INDEX "tenants_plan_key_lower_idx" ON "tenants" USING btree (lower("plan_key"));--> statement-breakpoint
INSERT INTO "subscription_plans" (
	"id", "key", "name", "tagline", "badge", "accent_color", "currency",
	"monthly_price_minor", "annual_price_minor", "is_popular", "is_custom",
	"audit_retention", "support_sla", "quotas", "entitlements", "sort_order"
) VALUES
(
	'01940000-0000-7000-8000-000000000001',
	'Starter',
	'Starter',
	'Ideal for small offices, individual freight operators, and pilot deployments.',
	'',
	NULL,
	'USD',
	4900,
	3900,
	false,
	false,
	'30 Days',
	'24h Standard',
	'{"offices":2,"staff":10,"clients":50,"storageGB":15,"invoicesPerMonth":200}'::jsonb,
	'[{"name":"Up to 2 Regional Offices","included":true},{"name":"10 Staff Seats & RBAC","included":true},{"name":"Standard Invoice Templates (up to 3)","included":true},{"name":"Operational Files Management (15 GB)","included":true},{"name":"Standard Email & Ticket Support (24h)","included":true},{"name":"30-Day Audit Trail Log Retention","included":true},{"name":"Advanced Dynamic Formula Invoicing","included":false},{"name":"Multi-Currency & Real-Time FX Conversion","included":false},{"name":"Custom RBAC Role Matrix Builder","included":false},{"name":"REST API & Webhooks Access","included":false},{"name":"Custom Domain & Tenant White-labeling","included":false},{"name":"Dedicated Account Manager & 99.99% SLA","included":false}]'::jsonb,
	1
),
(
	'01940000-0000-7000-8000-000000000002',
	'Standard',
	'Standard',
	'Designed for growing logistics firms scaling multi-office regional operations.',
	'',
	NULL,
	'USD',
	14900,
	11900,
	false,
	false,
	'90 Days',
	'8h Priority',
	'{"offices":6,"staff":35,"clients":250,"storageGB":100,"invoicesPerMonth":1500}'::jsonb,
	'[{"name":"Up to 6 Regional Offices","included":true},{"name":"35 Staff Seats with Granular Permissions","included":true},{"name":"Standard & Sectioned Invoice Templates","included":true},{"name":"Operational Files & Cargo Manifests (100 GB)","included":true},{"name":"Priority Support (8-hour SLA response)","included":true},{"name":"90-Day Audit Trail Log Retention","included":true},{"name":"Advanced Dynamic Formula Invoicing","included":true},{"name":"Multi-Currency & Real-Time FX Conversion","included":true},{"name":"Custom RBAC Role Matrix Builder","included":false},{"name":"REST API & Webhooks Access","included":false},{"name":"Custom Domain & Tenant White-labeling","included":false},{"name":"Dedicated Account Manager & 99.99% SLA","included":false}]'::jsonb,
	2
),
(
	'01940000-0000-7000-8000-000000000003',
	'Professional',
	'Professional',
	'Full operational suite for established commercial maritime & freight carriers.',
	'Most Popular',
	NULL,
	'USD',
	34900,
	27900,
	true,
	false,
	'1 Year',
	'2h Priority',
	'{"offices":20,"staff":120,"clients":1500,"storageGB":500,"invoicesPerMonth":8000}'::jsonb,
	'[{"name":"Up to 20 Regional Offices & Port Depots","included":true},{"name":"120 Staff Seats with Custom Role Matrices","included":true},{"name":"Unlimited Custom Formula Invoice Templates","included":true},{"name":"Operational Files & Customs Archive (500 GB)","included":true},{"name":"Expedited 24/7 Priority Support (2h response)","included":true},{"name":"1-Year Comprehensive Immutable Audit Trail","included":true},{"name":"Advanced Dynamic Formula Invoicing","included":true},{"name":"Multi-Currency & Real-Time FX Conversion","included":true},{"name":"Custom RBAC Role Matrix Builder","included":true},{"name":"REST API & Automated Webhooks Integration","included":true},{"name":"Custom Domain & Tenant White-labeling","included":false},{"name":"Dedicated Account Manager & 99.99% SLA","included":false}]'::jsonb,
	3
),
(
	'01940000-0000-7000-8000-000000000004',
	'Enterprise',
	'Enterprise',
	'Bespoke infrastructure, dedicated cluster compliance, and enterprise SLAs.',
	'Enterprise Grade',
	NULL,
	'USD',
	89900,
	71900,
	false,
	false,
	'Unlimited',
	'15m Dedicated',
	'{"offices":999,"staff":9999,"clients":99999,"storageGB":5000,"invoicesPerMonth":99999}'::jsonb,
	'[{"name":"Unlimited Regional Offices, Depots & Terminals","included":true},{"name":"Unlimited Staff Seats & Global SSO (SAML/Okta)","included":true},{"name":"Unlimited Custom Invoicing & Automated Billing Runs","included":true},{"name":"Dedicated Secure Cloud Storage (5+ TB)","included":true},{"name":"Dedicated Technical Account Manager & 15m SLA","included":true},{"name":"Unlimited Immutable Audit Log & Compliance Vault","included":true},{"name":"Advanced Dynamic Formula Invoicing","included":true},{"name":"Multi-Currency & Real-Time FX Conversion","included":true},{"name":"Custom RBAC Role Matrix Builder","included":true},{"name":"Full REST API & High-Throughput Event Streams","included":true},{"name":"Custom Domain, SSL & Tenant White-labeling","included":true},{"name":"99.99% Uptime SLA & Custom DPA/ISO Contracts","included":true}]'::jsonb,
	4
)
ON CONFLICT DO NOTHING;