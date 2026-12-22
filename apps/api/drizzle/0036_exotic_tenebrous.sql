ALTER TABLE "offices" DROP COLUMN "office_admin_role_management";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "allow_module_toggle";--> statement-breakpoint
-- Retired keys (catalog 5.0.0): clients no longer enable or disable modules.
DELETE FROM "role_permissions" WHERE "permission" IN ('office.module.enable', 'office.module.disable');--> statement-breakpoint
DELETE FROM "permissions" WHERE "key" IN ('office.module.enable', 'office.module.disable');--> statement-breakpoint
-- `custom_fields` is no longer a module; office grants and enabled rows cascade from the tenant grant.
DELETE FROM "tenant_module_grants" WHERE "module_key" = 'custom_fields';--> statement-breakpoint
DELETE FROM "office_module_configs" WHERE "module_key" = 'custom_fields';
