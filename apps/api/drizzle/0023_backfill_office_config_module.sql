-- Backfill office_config as granted (tenant and office) and enabled for every office
-- that has any Office Config dependent module granted.
INSERT INTO "tenant_module_grants" ("tenant_id", "module_key")
SELECT DISTINCT "tenant_id", 'office_config'
FROM "tenant_module_grants"
WHERE "module_key" IN ('roles', 'custom_fields', 'theme', 'invoice_templates', 'dashboard_config')
ON CONFLICT ("tenant_id", "module_key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "office_module_grants" ("tenant_id", "office_id", "module_key")
SELECT DISTINCT "tenant_id", "office_id", 'office_config'
FROM "office_module_grants"
WHERE "module_key" IN ('roles', 'custom_fields', 'theme', 'invoice_templates', 'dashboard_config')
ON CONFLICT ("office_id", "module_key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "office_modules" ("tenant_id", "office_id", "module_key")
SELECT DISTINCT "tenant_id", "office_id", 'office_config'
FROM "office_module_grants"
WHERE "module_key" IN ('roles', 'custom_fields', 'theme', 'invoice_templates', 'dashboard_config')
ON CONFLICT ("office_id", "module_key") DO NOTHING;
