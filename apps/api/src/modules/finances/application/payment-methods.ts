import type {
  CreatePaymentMethodRequest,
  RenamePaymentMethodRequest,
  ReorderPaymentMethodsRequest,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import {
  methodNotFound,
  type PaymentMethodRecord,
  type PaymentMethodRepositoryPort,
} from '../domain/ledger.js';
import type { PaymentMethodActor } from './decision.js';
import { auditChange } from './ledger.js';

export interface PaymentMethodUseCaseDeps {
  readonly methods: PaymentMethodRepositoryPort;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

const nameTaken = () =>
  new ConflictError('PAYMENT_METHOD_NAME_TAKEN', 'A payment method with this name already exists');

export class ListPaymentMethodsUseCase {
  constructor(private readonly deps: PaymentMethodUseCaseDeps) {}

  /** Every method, archived ones too, so old payments can name theirs. */
  execute(input: {
    readonly decision: PaymentMethodActor;
  }): Promise<readonly PaymentMethodRecord[]> {
    return this.deps.unitOfWork.execute((tx) => this.deps.methods.list(input.decision.scope, tx));
  }
}

export class CreatePaymentMethodUseCase {
  constructor(private readonly deps: PaymentMethodUseCaseDeps) {}

  execute(input: {
    readonly decision: PaymentMethodActor;
    readonly method: CreatePaymentMethodRequest;
  }): Promise<PaymentMethodRecord> {
    const { decision, method } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const created = await this.deps.methods.insert(decision.scope, method.name, tx);
      if (!created) throw nameTaken();
      await auditChange(
        this.deps,
        decision,
        {
          action: 'office.finance.payment_method.created',
          targetType: 'payment_method',
          targetId: created.id,
          metadata: { name: created.name },
        },
        tx,
      );
      return created;
    });
  }
}

export class RenamePaymentMethodUseCase {
  constructor(private readonly deps: PaymentMethodUseCaseDeps) {}

  execute(input: {
    readonly decision: PaymentMethodActor;
    readonly methodId: string;
    readonly rename: RenamePaymentMethodRequest;
  }): Promise<PaymentMethodRecord> {
    const { decision, methodId, rename } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const renamed = await this.deps.methods.rename(decision.scope, methodId, rename.name, tx);
      if (renamed === undefined) throw methodNotFound();
      if (renamed === null) throw nameTaken();
      await auditChange(
        this.deps,
        decision,
        {
          action: 'office.finance.payment_method.renamed',
          targetType: 'payment_method',
          targetId: methodId,
          metadata: { name: renamed.name },
        },
        tx,
      );
      return renamed;
    });
  }
}

export class ArchivePaymentMethodUseCase {
  constructor(private readonly deps: PaymentMethodUseCaseDeps) {}

  /** Archiving twice succeeds and changes nothing. Payments already made keep the method. */
  execute(input: {
    readonly decision: PaymentMethodActor;
    readonly methodId: string;
  }): Promise<PaymentMethodRecord> {
    const { decision, methodId } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await this.deps.methods.find(decision.scope, methodId, tx);
      if (!existing) throw methodNotFound();
      if (existing.status === 'archived') return existing;
      const archived = await this.deps.methods.archive(decision.scope, methodId, tx);
      if (!archived) throw methodNotFound();
      await auditChange(
        this.deps,
        decision,
        {
          action: 'office.finance.payment_method.archived',
          targetType: 'payment_method',
          targetId: methodId,
          metadata: { name: archived.name },
        },
        tx,
      );
      return archived;
    });
  }
}

export class ReorderPaymentMethodsUseCase {
  constructor(private readonly deps: PaymentMethodUseCaseDeps) {}

  execute(input: {
    readonly decision: PaymentMethodActor;
    readonly order: ReorderPaymentMethodsRequest;
  }): Promise<readonly PaymentMethodRecord[]> {
    const { decision, order } = input;
    return this.deps.unitOfWork.execute(async (tx) => {
      const current = await this.deps.methods.list(decision.scope, tx);
      const known = new Set(current.map((method) => method.id));
      if (order.ids.length !== known.size || !order.ids.every((id) => known.has(id))) {
        throw new ValidationError('Request validation failed', [
          {
            field: 'ids',
            message: 'List every payment method of the office exactly once',
            code: 'invalid_value',
          },
        ]);
      }
      await this.deps.methods.setOrder(decision.scope, order.ids, tx);
      await auditChange(
        this.deps,
        decision,
        {
          action: 'office.finance.payment_method.reordered',
          targetType: 'payment_method',
          targetId: order.ids[0] ?? '',
          metadata: { ids: order.ids },
        },
        tx,
      );
      return this.deps.methods.list(decision.scope, tx);
    });
  }
}
