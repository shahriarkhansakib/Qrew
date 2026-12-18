-- Phase 1 (additive): copy every Table A colon permission grant to its dot equivalent(s)
-- for all stored roles (system roles and custom roles), and grant office.settings.read /
-- office.settings.update to every role holding office:manage.
-- Colon grants are kept intact; ON CONFLICT DO NOTHING makes this idempotent.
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
