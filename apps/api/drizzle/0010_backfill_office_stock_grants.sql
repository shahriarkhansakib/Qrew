-- Grant the stock keys to system roles that already exist.
-- Fresh databases have no system roles yet; they get these keys when the roles are seeded.
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), r."id", grants."permission"
FROM "roles" r
JOIN (
  VALUES
    ('tenant_owner', 'office.commerce.stock.read'),
    ('tenant_owner', 'office.commerce.stock.receive'),
    ('tenant_owner', 'office.commerce.stock.adjust'),
    ('tenant_owner', 'office.commerce.stock.read_movements'),
    ('tenant_admin', 'office.commerce.stock.read'),
    ('tenant_admin', 'office.commerce.stock.receive'),
    ('tenant_admin', 'office.commerce.stock.adjust'),
    ('tenant_admin', 'office.commerce.stock.read_movements'),
    ('office_manager', 'office.commerce.stock.read'),
    ('office_manager', 'office.commerce.stock.read_movements'),
    ('office_member', 'office.commerce.stock.read'),
    ('office_member', 'office.commerce.stock.read_movements')
) AS grants("role_key", "permission") ON grants."role_key" = r."key"
WHERE r."tenant_id" IS NULL AND r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;
