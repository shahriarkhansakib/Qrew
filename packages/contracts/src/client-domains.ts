import { z } from 'zod';

const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

/**
 * A client address: a public host name only. Lowercased, one trailing dot dropped, and no scheme,
 * port, path or IP address. International names must be given in their `xn--` form.
 */
export const HostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/\.$/, ''))
  .pipe(z.string().max(253).regex(HOSTNAME_RE, 'Expected a host name such as app.example.com'));

const brandUrl = z.url({ protocol: /^https$/ }).max(2000);

/** What the platform team may set; `null` clears a field. */
export const TenantBrandUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  logoUrl: brandUrl.nullable().optional(),
  iconUrl: brandUrl.nullable().optional(),
});

export type TenantBrandUpdate = z.infer<typeof TenantBrandUpdateSchema>;

export const TenantBrandDtoSchema = z.object({
  /** The brand name, or the tenant's name when none is set. */
  displayName: z.string(),
  logoUrl: z.string().nullable(),
  iconUrl: z.string().nullable(),
});

export type TenantBrandDto = z.infer<typeof TenantBrandDtoSchema>;

/** Public: everything here is visible to anyone who knows the address. */
export const PublicHostDtoSchema = z.object({
  hostname: z.string(),
  tenantSlug: z.string(),
  brand: TenantBrandDtoSchema,
  primaryHost: z.string().nullable(),
  isPrimary: z.boolean(),
});

export type PublicHostDto = z.infer<typeof PublicHostDtoSchema>;
