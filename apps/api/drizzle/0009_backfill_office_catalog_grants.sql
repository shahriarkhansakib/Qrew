-- Grant the product and variant keys to system roles that already exist.
-- Fresh databases have no system roles yet; they get these keys when the roles are seeded.
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), r."id", grants."permission"
FROM "roles" r
JOIN (
  VALUES
    ('tenant_owner', 'office.commerce.product.read'),
    ('tenant_owner', 'office.commerce.product.create'),
    ('tenant_owner', 'office.commerce.product.update'),
    ('tenant_owner', 'office.commerce.product.archive'),
    ('tenant_owner', 'office.commerce.variant.read'),
    ('tenant_owner', 'office.commerce.variant.create'),
    ('tenant_owner', 'office.commerce.variant.update'),
    ('tenant_owner', 'office.commerce.variant.set_price'),
    ('tenant_owner', 'office.commerce.variant.archive'),
    ('tenant_admin', 'office.commerce.product.read'),
    ('tenant_admin', 'office.commerce.product.create'),
    ('tenant_admin', 'office.commerce.product.update'),
    ('tenant_admin', 'office.commerce.product.archive'),
    ('tenant_admin', 'office.commerce.variant.read'),
    ('tenant_admin', 'office.commerce.variant.create'),
    ('tenant_admin', 'office.commerce.variant.update'),
    ('tenant_admin', 'office.commerce.variant.set_price'),
    ('tenant_admin', 'office.commerce.variant.archive'),
    ('office_manager', 'office.commerce.product.read'),
    ('office_manager', 'office.commerce.variant.read'),
    ('office_member', 'office.commerce.product.read'),
    ('office_member', 'office.commerce.variant.read')
) AS grants("role_key", "permission") ON grants."role_key" = r."key"
WHERE r."tenant_id" IS NULL AND r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;
