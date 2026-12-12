-- Grant the order keys to system roles that already exist.
-- Fresh databases have no system roles yet; they get these keys when the roles are seeded.
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), r."id", grants."permission"
FROM "roles" r
JOIN (
  VALUES
    ('tenant_owner', 'office.commerce.order.read'),
    ('tenant_owner', 'office.commerce.order.create'),
    ('tenant_owner', 'office.commerce.order.update'),
    ('tenant_owner', 'office.commerce.order.cancel'),
    ('tenant_admin', 'office.commerce.order.read'),
    ('tenant_admin', 'office.commerce.order.create'),
    ('tenant_admin', 'office.commerce.order.update'),
    ('tenant_admin', 'office.commerce.order.cancel'),
    ('office_manager', 'office.commerce.order.read'),
    ('office_member', 'office.commerce.order.read')
) AS grants("role_key", "permission") ON grants."role_key" = r."key"
WHERE r."tenant_id" IS NULL AND r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;
