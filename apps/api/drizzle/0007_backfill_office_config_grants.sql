-- Grant the office module and custom field keys to system roles that already exist.
-- Fresh databases have no system roles yet; they get these keys when the roles are seeded.
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), r."id", grants."permission"
FROM "roles" r
JOIN (
  VALUES
    ('tenant_owner', 'office.module.read'),
    ('tenant_owner', 'office.module.enable'),
    ('tenant_owner', 'office.module.disable'),
    ('tenant_owner', 'office.custom_field.read'),
    ('tenant_owner', 'office.custom_field.create'),
    ('tenant_owner', 'office.custom_field.update'),
    ('tenant_owner', 'office.custom_field.retire'),
    ('tenant_admin', 'office.module.read'),
    ('tenant_admin', 'office.module.enable'),
    ('tenant_admin', 'office.module.disable'),
    ('tenant_admin', 'office.custom_field.read'),
    ('tenant_admin', 'office.custom_field.create'),
    ('tenant_admin', 'office.custom_field.update'),
    ('tenant_admin', 'office.custom_field.retire'),
    ('office_manager', 'office.custom_field.read'),
    ('office_member', 'office.custom_field.read')
) AS grants("role_key", "permission") ON grants."role_key" = r."key"
WHERE r."tenant_id" IS NULL AND r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;
