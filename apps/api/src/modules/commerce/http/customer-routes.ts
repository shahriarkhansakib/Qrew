import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  CreateCustomerRequestSchema,
  CustomerDetailDtoSchema,
  CustomerListDtoSchema,
  ListCustomersQuerySchema,
  UpdateCustomerRequestSchema,
  UuidV7Schema,
} from '@qrew/contracts';
import { openApiDefaultHook } from '../../../shared/openapi.js';
import { type AuthzEnvVariables, PERMISSIONS } from '../../authz/index.js';
import type {
  ArchiveCustomerUseCase,
  CreateCustomerUseCase,
  CustomerDetail,
  GetCustomerUseCase,
  ListCustomersUseCase,
  UpdateCustomerUseCase,
} from '../application/customers.js';
import type { OfficeDecision } from '../application/office-modules.js';
import type { CustomerRecord } from '../domain/customers.js';
import {
  body,
  type CommerceGuardDeps,
  createCommerceGuard,
  errors,
  json,
  OfficeParamsSchema,
  PREFIX,
} from './commerce-route-helpers.js';

const CustomerParamsSchema = OfficeParamsSchema.extend({ customerId: UuidV7Schema });

const listCustomersRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/customers`,
  tags: ['Customers'],
  summary: 'List and search the customers of an office',
  request: { params: OfficeParamsSchema, query: ListCustomersQuerySchema },
  responses: { 200: json(CustomerListDtoSchema, 'A page of customers'), ...errors },
});

const getCustomerRoute = createRoute({
  method: 'get',
  path: `${PREFIX}/customers/{customerId}`,
  tags: ['Customers'],
  summary: 'Read a customer with their order totals',
  request: { params: CustomerParamsSchema },
  responses: { 200: json(CustomerDetailDtoSchema, 'Customer'), ...errors },
});

const createCustomerRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/customers`,
  tags: ['Customers'],
  summary: 'Create a customer',
  request: { params: OfficeParamsSchema, body: body(CreateCustomerRequestSchema) },
  responses: { 201: json(CustomerDetailDtoSchema, 'Customer created'), ...errors },
});

const updateCustomerRoute = createRoute({
  method: 'patch',
  path: `${PREFIX}/customers/{customerId}`,
  tags: ['Customers'],
  summary: 'Change the name, phone, email or custom fields of a customer',
  request: { params: CustomerParamsSchema, body: body(UpdateCustomerRequestSchema) },
  responses: { 200: json(CustomerDetailDtoSchema, 'Customer updated'), ...errors },
});

const archiveCustomerRoute = createRoute({
  method: 'post',
  path: `${PREFIX}/customers/{customerId}/archive`,
  tags: ['Customers'],
  summary: 'Archive a customer',
  request: { params: CustomerParamsSchema },
  responses: { 200: json(CustomerDetailDtoSchema, 'Customer archived'), ...errors },
});

function toCustomerDto(record: CustomerRecord) {
  return {
    ...record,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toDetailDto({ customer, orderCount, totalSpentMinor }: CustomerDetail) {
  return { ...toCustomerDto(customer), orderCount, totalSpentMinor };
}

export function createCustomerRouter(
  deps: CommerceGuardDeps & {
    readonly listCustomers: ListCustomersUseCase;
    readonly getCustomer: GetCustomerUseCase;
    readonly createCustomer: CreateCustomerUseCase;
    readonly updateCustomer: UpdateCustomerUseCase;
    readonly archiveCustomer: ArchiveCustomerUseCase;
  },
): OpenAPIHono<{ Variables: AuthzEnvVariables }> {
  const router = new OpenAPIHono<{ Variables: AuthzEnvVariables }>({
    defaultHook: openApiDefaultHook,
  });
  const guard = createCommerceGuard(router, deps);

  guard('GET', '/customers', PERMISSIONS.OFFICE_CRM_CONTACT_READ);
  guard('GET', '/customers/:customerId', PERMISSIONS.OFFICE_CRM_CONTACT_READ);
  guard('POST', '/customers', PERMISSIONS.OFFICE_CRM_CONTACT_CREATE);
  guard('PATCH', '/customers/:customerId', PERMISSIONS.OFFICE_CRM_CONTACT_UPDATE);
  guard('POST', '/customers/:customerId/archive', PERMISSIONS.OFFICE_CRM_CONTACT_ARCHIVE);

  router.openapi(listCustomersRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const query = c.req.valid('query');
    const { items, totalItems } = await deps.listCustomers.execute({ decision, query });
    return c.json(
      {
        items: items.map(toCustomerDto),
        meta: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems,
          totalPages: Math.ceil(totalItems / query.pageSize),
        },
      },
      200,
    );
  });

  router.openapi(getCustomerRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { customerId } = c.req.valid('param');
    const detail = await deps.getCustomer.execute({ decision, customerId });
    return c.json(toDetailDto(detail), 200);
  });

  router.openapi(createCustomerRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const customer = c.req.valid('json');
    const detail = await deps.createCustomer.execute({ decision, customer });
    return c.json(toDetailDto(detail), 201);
  });

  router.openapi(updateCustomerRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { customerId } = c.req.valid('param');
    const changes = c.req.valid('json');
    const detail = await deps.updateCustomer.execute({ decision, customerId, changes });
    return c.json(toDetailDto(detail), 200);
  });

  router.openapi(archiveCustomerRoute, async (c) => {
    const decision = c.get('authzDecision') as OfficeDecision;
    const { customerId } = c.req.valid('param');
    const detail = await deps.archiveCustomer.execute({ decision, customerId });
    return c.json(toDetailDto(detail), 200);
  });

  return router;
}
