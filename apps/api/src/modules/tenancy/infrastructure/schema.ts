import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateId } from '../../../shared/id.js';
import { authUsers } from '../../authn/infrastructure/schema.js';
import { roles } from '../../authz/infrastructure/schema.js';

export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: text('status', { enum: ['active', 'suspended'] })
      .notNull()
      .default('active'),
    planKey: text('plan_key').notNull().default('enterprise'),
    // Brand shown on the tenant's client address (ADR-0012); the name falls back to `name`.
    displayName: text('display_name'),
    logoUrl: text('logo_url'),
    iconUrl: text('icon_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tenants_slug_uq').on(t.slug),
    index('tenants_plan_key_lower_idx').on(sql`lower(${t.planKey})`),
  ],
);

export const offices = pgTable(
  'offices',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('offices_tenant_id_id_uq').on(t.tenantId, t.id),
    uniqueIndex('offices_tenant_id_slug_uq').on(t.tenantId, t.slug),
    index('offices_tenant_id_idx').on(t.tenantId),
  ],
);

/** Client addresses (ADR-0012). A removed row stays, so a hostname has one row for good. */
export const tenantDomains = pgTable(
  'tenant_domains',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    /** Reserved for office addresses; unused. */
    officeId: uuid('office_id'),
    hostname: text('hostname').notNull(),
    status: text('status', { enum: ['pending', 'active', 'removed'] })
      .notNull()
      .default('pending'),
    isPrimary: boolean('is_primary').notNull().default(false),
    lastCheckResult: text('last_check_result'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tenant_domains_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    uniqueIndex('tenant_domains_hostname_uq').on(t.hostname),
    uniqueIndex('tenant_domains_primary_uq').on(t.tenantId).where(sql`${t.isPrimary}`),
    index('tenant_domains_tenant_idx').on(t.tenantId),
    check('tenant_domains_hostname_lowercase', sql`${t.hostname} = lower(${t.hostname})`),
    check('tenant_domains_primary_is_active', sql`NOT ${t.isPrimary} OR ${t.status} = 'active'`),
  ],
);

export const tenantMemberships = pgTable(
  'tenant_memberships',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => authUsers.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['active', 'suspended', 'revoked'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tenant_memberships_tenant_email_uq').on(t.tenantId, t.email),
    uniqueIndex('tenant_memberships_tenant_user_uq')
      .on(t.tenantId, t.userId)
      .where(sql`${t.userId} IS NOT NULL`),
    unique('tenant_memberships_tenant_id_uq').on(t.tenantId, t.id),
    index('tenant_memberships_user_id_idx').on(t.userId),
    index('tenant_memberships_role_id_idx').on(t.roleId),
  ],
);

export const tenantMemberSessions = pgTable(
  'tenant_member_sessions',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tenant_member_sessions_tenant_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('cascade'),
    uniqueIndex('tenant_member_sessions_token_hash_uq').on(t.tokenHash),
    index('tenant_member_sessions_membership_idx').on(t.tenantId, t.membershipId),
    index('tenant_member_sessions_expires_idx').on(t.expiresAt),
  ],
);

export const tenantMemberPasswordResets = pgTable(
  'tenant_member_password_resets',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tenant_member_password_resets_tenant_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('cascade'),
    uniqueIndex('tenant_member_password_resets_token_hash_uq').on(t.tokenHash),
    index('tenant_member_password_resets_membership_idx').on(t.tenantId, t.membershipId),
  ],
);

export const officeAssignments = pgTable(
  'office_assignments',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    officeId: uuid('office_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'restrict' }),
    status: text('status', { enum: ['active', 'revoked'] })
      .notNull()
      .default('active'),
    /** True when `roleId` is the built-in `office_owner` role. Written by the repository only. */
    isOwner: boolean('is_owner').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'office_assignments_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'office_assignments_tenant_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('cascade'),
    unique('office_assignments_tenant_office_id_uq').on(t.tenantId, t.officeId, t.id),
    uniqueIndex('office_assignments_unique_uq').on(t.tenantId, t.officeId, t.membershipId),
    index('office_assignments_role_id_idx').on(t.roleId),
    uniqueIndex('office_assignments_active_owner_uq')
      .on(t.officeId)
      .where(sql`${t.isOwner} AND ${t.status} = 'active'`),
  ],
);

export const tenantMemberRoles = pgTable(
  'tenant_member_roles',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id').notNull(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tenant_member_roles_tenant_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [tenantMemberships.tenantId, tenantMemberships.id],
    }).onDelete('cascade'),
    uniqueIndex('tenant_member_roles_uq').on(t.tenantId, t.membershipId, t.roleId),
    index('tenant_member_roles_membership_idx').on(t.tenantId, t.membershipId),
    index('tenant_member_roles_role_id_idx').on(t.roleId),
  ],
);

export const officeAssignmentRoles = pgTable(
  'office_assignment_roles',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    officeId: uuid('office_id').notNull(),
    assignmentId: uuid('assignment_id').notNull(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'office_assignment_roles_tenant_office_assignment_fk',
      columns: [t.tenantId, t.officeId, t.assignmentId],
      foreignColumns: [
        officeAssignments.tenantId,
        officeAssignments.officeId,
        officeAssignments.id,
      ],
    }).onDelete('cascade'),
    uniqueIndex('office_assignment_roles_uq').on(t.tenantId, t.assignmentId, t.roleId),
    index('office_assignment_roles_assignment_idx').on(t.tenantId, t.officeId, t.assignmentId),
    index('office_assignment_roles_role_id_idx').on(t.roleId),
  ],
);

export const tenantInvitations = pgTable(
  'tenant_invitations',
  {
    id: uuid('id').primaryKey().$defaultFn(generateId),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    roleId: uuid('role_id').references(() => roles.id, { onDelete: 'set null' }),
    officeId: uuid('office_id'),
    officeRoleId: uuid('office_role_id').references(() => roles.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull(),
    status: text('status', { enum: ['pending', 'accepted', 'revoked', 'expired'] })
      .notNull()
      .default('pending'),
    invitedByUserId: uuid('invited_by_user_id').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    invitedByMembershipId: uuid('invited_by_membership_id').references(() => tenantMemberships.id, {
      onDelete: 'set null',
    }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    acceptedByMembershipId: uuid('accepted_by_membership_id').references(
      () => tenantMemberships.id,
      { onDelete: 'set null' },
    ),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tenant_invitations_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    uniqueIndex('tenant_invitations_token_hash_uq').on(t.tokenHash),
    uniqueIndex('tenant_invitations_pending_email_uq')
      .on(t.tenantId, t.email)
      .where(sql`${t.status} = 'pending'`),
    index('tenant_invitations_tenant_id_idx').on(t.tenantId),
    index('tenant_invitations_email_idx').on(t.email),
    index('tenant_invitations_role_id_idx').on(t.roleId),
    index('tenant_invitations_office_id_idx').on(t.officeId),
    index('tenant_invitations_office_role_id_idx').on(t.officeRoleId),
    index('tenant_invitations_invited_by_idx').on(t.invitedByUserId),
    index('tenant_invitations_invited_by_membership_idx').on(t.invitedByMembershipId),
  ],
);

export const tenantModuleGrants = pgTable(
  'tenant_module_grants',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    moduleKey: text('module_key').notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    /** Platform user id or null for CLI provisioning. No FK so history survives user deletion. */
    grantedBy: uuid('granted_by'),
  },
  (t) => [primaryKey({ name: 'tenant_module_grants_pk', columns: [t.tenantId, t.moduleKey] })],
);

export const officeModuleGrants = pgTable(
  'office_module_grants',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    moduleKey: text('module_key').notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    /** Platform user id or null for CLI provisioning. No FK so history survives user deletion. */
    grantedBy: uuid('granted_by'),
  },
  (t) => [
    primaryKey({ name: 'office_module_grants_pk', columns: [t.officeId, t.moduleKey] }),
    unique('office_module_grants_tenant_office_module_uq').on(t.tenantId, t.officeId, t.moduleKey),
    foreignKey({
      name: 'office_module_grants_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'office_module_grants_tenant_grant_fk',
      columns: [t.tenantId, t.moduleKey],
      foreignColumns: [tenantModuleGrants.tenantId, tenantModuleGrants.moduleKey],
    }).onDelete('cascade'),
    index('office_module_grants_tenant_office_idx').on(t.tenantId, t.officeId),
  ],
);

export const officeModules = pgTable(
  'office_modules',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    moduleKey: text('module_key').notNull(),
    enabledAt: timestamp('enabled_at', { withTimezone: true }).notNull().defaultNow(),
    /** Tenant membership id. No FK, so deleting a member keeps the module enabled. */
    enabledBy: uuid('enabled_by'),
  },
  (t) => [
    primaryKey({ name: 'office_modules_pk', columns: [t.officeId, t.moduleKey] }),
    foreignKey({
      name: 'office_modules_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'office_modules_office_grant_fk',
      columns: [t.tenantId, t.officeId, t.moduleKey],
      foreignColumns: [
        officeModuleGrants.tenantId,
        officeModuleGrants.officeId,
        officeModuleGrants.moduleKey,
      ],
    }).onDelete('cascade'),
    index('office_modules_tenant_office_idx').on(t.tenantId, t.officeId),
  ],
);

export const officeModuleConfigs = pgTable(
  'office_module_configs',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    moduleKey: text('module_key').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    version: integer('version').notNull().default(1),
    /** User or membership id; no FK so config history survives member/user deletion. */
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'office_module_configs_pk', columns: [t.officeId, t.moduleKey] }),
    foreignKey({
      name: 'office_module_configs_tenant_office_fk',
      columns: [t.tenantId, t.officeId],
      foreignColumns: [offices.tenantId, offices.id],
    }).onDelete('cascade'),
    index('office_module_configs_tenant_office_idx').on(t.tenantId, t.officeId),
    check('office_module_configs_version_check', sql`${t.version} >= 1`),
  ],
);

/** Per-office, per-module "client can change this" section switches. No row means all off. */
export const officeModuleSectionSwitches = pgTable(
  'office_module_section_switches',
  {
    tenantId: uuid('tenant_id').notNull(),
    officeId: uuid('office_id').notNull(),
    moduleKey: text('module_key').notNull(),
    sections: jsonb('sections').$type<Record<string, boolean>>().notNull().default({}),
    version: integer('version').notNull().default(1),
    /** Platform user id; no FK so switch history survives user deletion. */
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'office_module_section_switches_pk', columns: [t.officeId, t.moduleKey] }),
    foreignKey({
      name: 'office_module_section_switches_grant_fk',
      columns: [t.tenantId, t.officeId, t.moduleKey],
      foreignColumns: [
        officeModuleGrants.tenantId,
        officeModuleGrants.officeId,
        officeModuleGrants.moduleKey,
      ],
    }).onDelete('cascade'),
    index('office_module_section_switches_tenant_office_idx').on(t.tenantId, t.officeId),
    check('office_module_section_switches_version_check', sql`${t.version} >= 1`),
  ],
);

export const tenantLabels = pgTable(
  'tenant_labels',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    labels: jsonb('labels').$type<Record<string, Record<string, string>>>().notNull().default({}),
    /** Structure-word overrides (`tenant` / `office` / `member`), each `{ singular, plural }`. */
    terms: jsonb('terms')
      .$type<Record<string, { singular: string; plural: string }>>()
      .notNull()
      .default({}),
    version: integer('version').notNull().default(1),
    /** Platform user id; no FK so label history survives user deletion. */
    updatedBy: uuid('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('tenant_labels_version_check', sql`${t.version} >= 1`)],
);
