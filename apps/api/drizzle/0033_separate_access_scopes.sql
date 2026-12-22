ALTER TABLE "office_assignments" ALTER COLUMN "role_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ALTER COLUMN "role_id" DROP NOT NULL;--> statement-breakpoint
UPDATE "tenant_memberships" SET "role_id" = NULL WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "is_system" = true AND "key" IN ('tenant_admin', 'office_manager', 'office_member'));--> statement-breakpoint
UPDATE "office_assignments" SET "role_id" = NULL WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "is_system" = true AND "key" IN ('tenant_admin', 'office_manager', 'office_member'));--> statement-breakpoint
DELETE FROM "tenant_member_roles" WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "is_system" = true AND "key" IN ('tenant_admin', 'office_manager', 'office_member'));--> statement-breakpoint
DELETE FROM "office_assignment_roles" WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "is_system" = true AND "key" IN ('tenant_admin', 'office_manager', 'office_member'));--> statement-breakpoint
DELETE FROM "roles" WHERE "is_system" = true AND "key" IN ('tenant_admin', 'office_manager', 'office_member');