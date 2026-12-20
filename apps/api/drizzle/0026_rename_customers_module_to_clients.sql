-- Rename the module key `customers` to `clients` and drop the reserved key `crm` (#95).
-- Replace the `office.crm.contact.*` permissions with `office.client.*` and remove the
-- unused `office.crm.{activity,pipeline,deal}.*` permissions. Forward-only and idempotent.

-- 1. Module grants: the composite foreign keys have no ON UPDATE action, so copy the parent
--    rows first, repoint the children, then delete the old parents.
INSERT INTO "tenant_module_grants" ("tenant_id", "module_key", "granted_at", "granted_by")
SELECT "tenant_id", 'clients', "granted_at", "granted_by"
FROM "tenant_module_grants"
WHERE "module_key" = 'customers'
ON CONFLICT ("tenant_id", "module_key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "office_module_grants" ("tenant_id", "office_id", "module_key", "granted_at", "granted_by")
SELECT "tenant_id", "office_id", 'clients', "granted_at", "granted_by"
FROM "office_module_grants"
WHERE "module_key" = 'customers'
ON CONFLICT ("office_id", "module_key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "office_modules" ("tenant_id", "office_id", "module_key", "enabled_at", "enabled_by")
SELECT "tenant_id", "office_id", 'clients', "enabled_at", "enabled_by"
FROM "office_modules"
WHERE "module_key" = 'customers'
ON CONFLICT ("office_id", "module_key") DO NOTHING;
--> statement-breakpoint
DELETE FROM "office_modules" WHERE "module_key" IN ('customers', 'crm');
--> statement-breakpoint
DELETE FROM "office_module_grants" WHERE "module_key" IN ('customers', 'crm');
--> statement-breakpoint
DELETE FROM "tenant_module_grants" WHERE "module_key" IN ('customers', 'crm');
--> statement-breakpoint

-- 2. Per-office module configuration (#94).
DELETE FROM "office_module_configs" c
WHERE c."module_key" = 'customers'
  AND EXISTS (
    SELECT 1 FROM "office_module_configs" n
    WHERE n."office_id" = c."office_id" AND n."module_key" = 'clients'
  );
--> statement-breakpoint
UPDATE "office_module_configs" SET "module_key" = 'clients' WHERE "module_key" = 'customers';
--> statement-breakpoint
DELETE FROM "office_module_configs" WHERE "module_key" = 'crm';
--> statement-breakpoint

-- 3. Tenant label overrides (#94) are keyed by module key. An existing `clients` entry wins.
UPDATE "tenant_labels"
SET "labels" = jsonb_build_object('clients', "labels" -> 'customers') || ("labels" - 'customers')
WHERE "labels" ? 'customers';
--> statement-breakpoint
UPDATE "tenant_labels" SET "labels" = "labels" - 'crm' WHERE "labels" ? 'crm';
--> statement-breakpoint

-- 4. Permissions. Catalog codes stay; keys and the catalog group change.
UPDATE "permissions"
SET "key" = 'office.client.' || substr("key", length('office.crm.contact.') + 1),
    "module_key" = 'Clients',
    "description" = replace(replace("description", ' contacts', ' clients'), ' contact', ' client')
WHERE "key" LIKE 'office.crm.contact.%';
--> statement-breakpoint
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), "role_id", 'office.client.' || substr("permission", length('office.crm.contact.') + 1)
FROM "role_permissions"
WHERE "permission" LIKE 'office.crm.contact.%'
ON CONFLICT ("role_id", "permission") DO NOTHING;
--> statement-breakpoint
-- Removes the renamed rows and the unused activity, pipeline and deal keys.
DELETE FROM "role_permissions" WHERE "permission" LIKE 'office.crm.%';
--> statement-breakpoint
DELETE FROM "permissions" WHERE "key" LIKE 'office.crm.%';
