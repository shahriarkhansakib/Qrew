-- Phase 2 of #23: defensively backfill any colon grants created after 0020,
-- then retire the 10 legacy colon keys from role_permissions and permissions.
-- Safe to run twice (ON CONFLICT DO NOTHING + idempotent DELETEs).

INSERT INTO "role_permissions" ("id", "role_id", "permission")
SELECT uuidv7(), rp."role_id", mapping."dot_key"
FROM "role_permissions" rp
JOIN (
  VALUES
    ('platform:status:read', 'platform.read'),
    ('platform:admins:manage', 'platform.member.add'),
    ('platform:admins:manage', 'platform.member.assign_role'),
    ('platform:admins:manage', 'platform.member.remove'),
    ('platform:tenants:read', 'platform.tenant.read'),
    ('platform:tenants:manage', 'platform.tenant.manage'),
    ('tenant:read', 'tenant.read'),
    ('tenant:manage', 'tenant.update'),
    ('office:create', 'office.create'),
    ('office:list', 'office.read'),
    ('office:read', 'office.profile.read'),
    ('office:manage', 'office.profile.update'),
    ('office:manage', 'office.settings.read'),
    ('office:manage', 'office.settings.update')
) AS mapping("colon_key", "dot_key") ON mapping."colon_key" = rp."permission"
ON CONFLICT ("role_id", "permission") DO NOTHING;

DELETE FROM "role_permissions"
WHERE "permission" IN (
  'platform:status:read',
  'platform:admins:manage',
  'platform:tenants:read',
  'platform:tenants:manage',
  'tenant:read',
  'tenant:manage',
  'office:create',
  'office:list',
  'office:read',
  'office:manage'
);

DELETE FROM "permissions"
WHERE "key" IN (
  'platform:status:read',
  'platform:admins:manage',
  'platform:tenants:read',
  'platform:tenants:manage',
  'tenant:read',
  'tenant:manage',
  'office:create',
  'office:list',
  'office:read',
  'office:manage'
);
