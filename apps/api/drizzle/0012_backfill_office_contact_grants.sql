-- Grant the contact keys to system roles that already exist.
-- Fresh databases have no system roles yet; they get these keys when the roles are seeded.
INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), r."id", grants."permission"
FROM "roles" r
JOIN (
  VALUES
    ('tenant_owner', 'office.crm.contact.read'),
    ('tenant_owner', 'office.crm.contact.create'),
    ('tenant_owner', 'office.crm.contact.update'),
    ('tenant_owner', 'office.crm.contact.archive'),
    ('tenant_admin', 'office.crm.contact.read'),
    ('tenant_admin', 'office.crm.contact.create'),
    ('tenant_admin', 'office.crm.contact.update'),
    ('tenant_admin', 'office.crm.contact.archive'),
    ('office_manager', 'office.crm.contact.read'),
    ('office_member', 'office.crm.contact.read')
) AS grants("role_key", "permission") ON grants."role_key" = r."key"
WHERE r."tenant_id" IS NULL AND r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;
