import { z } from 'zod';
import { CatalogStatusSchema } from './commerce-products.js';
import { createPaginatedResponseSchema, PaginationQuerySchema, UuidV7Schema } from './common.js';

const CustomerNameSchema = z.string().trim().min(1).max(200);
/**
 * Spaces, dots, dashes and brackets are dropped and a leading `+` is kept, so one number is
 * stored one way. No country code is added.
 */
const PhoneSchema = z
  .string()
  .trim()
  .max(32)
  .transform((phone) => phone.replace(/[\s().-]/g, ''))
  .pipe(z.string().regex(/^\+?[0-9]{3,20}$/, 'Expected a phone number'));
const EmailSchema = z.string().trim().pipe(z.email().max(254));
/** Values are checked against the office's field definitions; `null` clears a field. */
const CustomFieldsSchema = z.record(z.string(), z.unknown());

export const CreateCustomerRequestSchema = z.strictObject({
  name: CustomerNameSchema,
  phone: PhoneSchema.nullable().default(null),
  email: EmailSchema.nullable().default(null),
  fields: CustomFieldsSchema.default({}),
});
export type CreateCustomerRequest = z.infer<typeof CreateCustomerRequestSchema>;

/** `null` clears the phone or email. */
export const UpdateCustomerRequestSchema = z
  .strictObject({
    name: CustomerNameSchema.optional(),
    phone: PhoneSchema.nullable().optional(),
    email: EmailSchema.nullable().optional(),
    fields: CustomFieldsSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Provide at least one property to update');
export type UpdateCustomerRequest = z.infer<typeof UpdateCustomerRequestSchema>;

export const ListCustomersQuerySchema = PaginationQuerySchema.extend({
  /** Matches part of the name, phone or email. */
  search: z.string().trim().max(200).optional(),
  status: CatalogStatusSchema.default('active'),
});
export type ListCustomersQuery = z.infer<typeof ListCustomersQuerySchema>;

export const CustomerDtoSchema = z.object({
  id: UuidV7Schema,
  tenantId: UuidV7Schema,
  officeId: UuidV7Schema,
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  fields: CustomFieldsSchema,
  status: CatalogStatusSchema,
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CustomerDto = z.infer<typeof CustomerDtoSchema>;

/** One customer, with their order totals. Lists do not carry these. */
export const CustomerDetailDtoSchema = CustomerDtoSchema.extend({
  orderCount: z.number().int().nonnegative(),
  /** Minor units of the office currency. */
  totalSpentMinor: z.number().int().nonnegative(),
});
export type CustomerDetailDto = z.infer<typeof CustomerDetailDtoSchema>;

export const CustomerListDtoSchema = createPaginatedResponseSchema(CustomerDtoSchema);
export type CustomerListDto = z.infer<typeof CustomerListDtoSchema>;
