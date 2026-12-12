import type { CreateCustomerRequest, UpdateCustomerRequest } from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, type ErrorDetail } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { FieldDefinitionRepositoryPort } from '../domain/commerce.js';
import {
  type CustomerPageQuery,
  type CustomerRecord,
  type CustomerRepositoryPort,
  customerNotFound,
} from '../domain/customers.js';
import { assertValid, customValues } from './custom-values.js';
import type { OfficeDecision } from './office-modules.js';

export interface CustomerUseCaseDeps {
  readonly customers: CustomerRepositoryPort;
  readonly fieldDefinitions: FieldDefinitionRepositoryPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

export interface CustomerDetail {
  readonly customer: CustomerRecord;
  readonly orderCount: number;
  readonly totalSpentMinor: number;
}

/** Orders do not exist yet; they will supply these totals. */
function toDetail(customer: CustomerRecord): CustomerDetail {
  return { customer, orderCount: 0, totalSpentMinor: 0 };
}

/** The audit log names what changed, never the customer's personal data. */
function recordAudit(
  auditLog: AuditLogPort,
  decision: OfficeDecision,
  action: 'created' | 'updated' | 'archived',
  targetId: string,
  metadata: Record<string, unknown>,
  tx: TransactionContext,
): Promise<void> {
  return auditLog.record(
    {
      actorUserId: decision.actorUserId,
      tenantId: decision.scope.tenantId,
      officeId: decision.scope.officeId,
      scopeType: 'office',
      action: `office.crm.contact.${action}`,
      targetType: 'customer',
      targetId,
      metadata: { actorMembershipId: decision.actorMembershipId, ...metadata },
    },
    tx,
  );
}

async function lockCustomer(
  deps: CustomerUseCaseDeps,
  decision: OfficeDecision,
  customerId: string,
  tx: TransactionContext,
): Promise<CustomerRecord> {
  const customer = await deps.customers.findCustomer(decision.scope, customerId, tx);
  if (!customer) {
    throw customerNotFound();
  }
  return customer;
}

export class ListCustomersUseCase {
  constructor(private readonly deps: CustomerUseCaseDeps) {}

  execute(input: { readonly decision: OfficeDecision; readonly query: CustomerPageQuery }) {
    return this.deps.customers.listCustomers(input.decision.scope, input.query);
  }
}

export class GetCustomerUseCase {
  constructor(private readonly deps: CustomerUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly customerId: string;
  }): Promise<CustomerDetail> {
    const customer = await this.deps.customers.findCustomer(input.decision.scope, input.customerId);
    if (!customer) {
      throw customerNotFound();
    }
    return toDetail(customer);
  }
}

export class CreateCustomerUseCase {
  constructor(private readonly deps: CustomerUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly customer: CreateCustomerRequest;
  }): Promise<CustomerDetail> {
    const { decision, customer } = input;
    const { tenantId, officeId } = decision.scope;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope, 'customer');
    const details: ErrorDetail[] = [];
    const fields = customValues('customer', customer.fields, definitions, details);
    assertValid(details);

    return this.deps.unitOfWork.execute(async (tx) => {
      const created = await this.deps.customers.insertCustomer(
        { ...customer, fields, tenantId, officeId },
        tx,
      );
      await recordAudit(this.deps.auditLog, decision, 'created', created.id, {}, tx);
      return toDetail(created);
    });
  }
}

export class UpdateCustomerUseCase {
  constructor(private readonly deps: CustomerUseCaseDeps) {}

  async execute(input: {
    readonly decision: OfficeDecision;
    readonly customerId: string;
    readonly changes: UpdateCustomerRequest;
  }): Promise<CustomerDetail> {
    const { decision, customerId, changes } = input;
    const definitions = await this.deps.fieldDefinitions.listActive(decision.scope, 'customer');

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockCustomer(this.deps, decision, customerId, tx);
      if (existing.status === 'archived') {
        throw new ConflictError('RECORD_ARCHIVED', 'An archived record cannot be changed');
      }
      const details: ErrorDetail[] = [];
      const fields =
        changes.fields &&
        customValues('customer', changes.fields, definitions, details, { stored: existing.fields });
      assertValid(details);

      const updated = await this.deps.customers.updateCustomer(
        decision.scope,
        customerId,
        { ...changes, fields },
        tx,
      );
      await recordAudit(
        this.deps.auditLog,
        decision,
        'updated',
        customerId,
        { changed: Object.keys(changes) },
        tx,
      );
      return toDetail(updated);
    });
  }
}

export class ArchiveCustomerUseCase {
  constructor(private readonly deps: CustomerUseCaseDeps) {}

  /** Idempotent. The record stays readable and its phone can be used again. */
  async execute(input: {
    readonly decision: OfficeDecision;
    readonly customerId: string;
  }): Promise<CustomerDetail> {
    const { decision, customerId } = input;

    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await lockCustomer(this.deps, decision, customerId, tx);
      if (existing.status === 'archived') {
        return toDetail(existing);
      }
      const archived = await this.deps.customers.updateCustomer(
        decision.scope,
        customerId,
        { status: 'archived', archivedAt: new Date() },
        tx,
      );
      await recordAudit(this.deps.auditLog, decision, 'archived', customerId, {}, tx);
      return toDetail(archived);
    });
  }
}
