-- Only the platform manages domains now (ADR-0012, #146). Seeding never updates an existing
-- permission row, so retire the four keys here and drop their grants. Forward-only and idempotent.
UPDATE "permissions" SET "is_active" = false
WHERE "key" IN ('tenant.domain.read', 'tenant.domain.add', 'tenant.domain.verify', 'tenant.domain.remove');
--> statement-breakpoint
DELETE FROM "role_permissions"
WHERE "permission" IN ('tenant.domain.read', 'tenant.domain.add', 'tenant.domain.verify', 'tenant.domain.remove');
