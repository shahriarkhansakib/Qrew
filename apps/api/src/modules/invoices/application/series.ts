/** Named issued-number series that several templates of an office can share. */
import {
  type CreateInvoiceSeriesRequest,
  type InvoiceSeriesDto,
  type InvoiceSeriesListDto,
  numberResetProblem,
  parseNumberFormat,
  type UpdateInvoiceSeriesRequest,
} from '@qrew/contracts';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import { numberingsConflict } from '../domain/number-overlap.js';
import type { NumberSeriesRecord } from '../domain/templates.js';
import { seriesScope } from './invoice-numbers.js';
import { templateLockKey } from './office-locks.js';
import type { InvoiceTemplateActor, InvoiceTemplatesUseCaseDeps } from './templates.js';

export class InvoiceSeriesService {
  constructor(private readonly deps: InvoiceTemplatesUseCaseDeps) {}

  async list(decision: InvoiceTemplateActor): Promise<InvoiceSeriesListDto> {
    const series = await this.deps.templates.listSeries(decision.scope);
    return { items: await Promise.all(series.map((one) => this.toDto(decision, one))) };
  }

  create(
    decision: InvoiceTemplateActor,
    request: CreateInvoiceSeriesRequest,
  ): Promise<InvoiceSeriesDto> {
    return this.write(decision, async (tx) => {
      await this.assertNameFree(decision, null, request.name, tx);
      const created = await this.deps.templates.insertSeries(
        {
          tenantId: decision.scope.tenantId,
          officeId: decision.scope.officeId,
          name: request.name,
          prefix: request.prefix,
          resetPeriod: request.resetPeriod,
        },
        tx,
      );
      await this.setNext(decision, created, request.nextNumber, tx);
      await this.audit(decision, 'create', created.id, tx, { ...request });
      return this.toDto(decision, created, tx);
    });
  }

  update(
    decision: InvoiceTemplateActor,
    seriesId: string,
    request: UpdateInvoiceSeriesRequest,
  ): Promise<InvoiceSeriesDto> {
    return this.write(decision, async (tx) => {
      const all = await this.deps.templates.listSeries(decision.scope, tx);
      const existing = all.find((series) => series.id === seriesId);
      if (!existing) {
        throw new NotFoundError('INVOICE_SERIES_NOT_FOUND', 'Number series was not found');
      }
      const { name, prefix, resetPeriod, nextNumber } = request;
      if (name !== undefined) await this.assertNameFree(decision, seriesId, name, tx);
      const next: NumberSeriesRecord = {
        ...existing,
        ...(name !== undefined ? { name } : {}),
        ...(prefix !== undefined ? { prefix } : {}),
        ...(resetPeriod !== undefined ? { resetPeriod } : {}),
      };
      await this.assertTemplatesFit(decision, next, all, tx);

      /* A new reset period counts in another place, so the count is carried over. */
      const moved = next.resetPeriod !== existing.resetPeriod;
      const carried =
        nextNumber ?? (moved ? await this.nextNumber(decision, existing, tx) : undefined);
      const saved = await this.deps.templates.updateSeries(
        decision.scope,
        seriesId,
        { name: next.name, prefix: next.prefix, resetPeriod: next.resetPeriod },
        tx,
      );
      if (!saved) throw new Error('A locked number series is gone');
      if (carried !== undefined) await this.setNext(decision, saved, carried, tx);
      await this.audit(decision, 'update', seriesId, tx, { ...request });
      return this.toDto(decision, saved, tx);
    });
  }

  private write<T>(
    decision: InvoiceTemplateActor,
    work: (tx: TransactionContext) => Promise<T>,
  ): Promise<T> {
    const lock = templateLockKey(decision.scope.officeId);
    return this.deps.unitOfWork.executeWithAdvisoryLock(lock, work);
  }

  private async assertNameFree(
    decision: InvoiceTemplateActor,
    id: string | null,
    name: string,
    tx: TransactionContext,
  ): Promise<void> {
    const all = await this.deps.templates.listSeries(decision.scope, tx);
    if (all.some((s) => s.id !== id && s.name.toLowerCase() === name.toLowerCase())) {
      throw new ConflictError('SERIES_NAME_TAKEN', 'Another series already has this name');
    }
  }

  /** The changed series must still suit the formats of its templates and collide with no other. */
  private async assertTemplatesFit(
    decision: InvoiceTemplateActor,
    changed: NumberSeriesRecord,
    all: readonly NumberSeriesRecord[],
    tx: TransactionContext,
  ): Promise<void> {
    const templates = await this.deps.templates.listTemplates(decision.scope, tx);
    const series = all.map((one) => (one.id === changed.id ? changed : one));
    const numbered = templates.map((template) => ({
      ...template,
      series: series.find((one) => one.id === template.numberSeriesId),
    }));
    for (const template of numbered.filter((one) => one.numberSeriesId === changed.id)) {
      const parsed = parseNumberFormat(template.numbering.issued.format);
      const problem = parsed.ok ? numberResetProblem(parsed.parts, changed.resetPeriod) : null;
      if (problem) {
        const message = `Template ${template.code}: ${problem}`;
        throw new ValidationError(message, [{ field: 'resetPeriod', message }]);
      }
      const clash = numbered.find(
        (other) => other.id !== template.id && numberingsConflict(template, other),
      );
      if (clash) {
        throw new ConflictError(
          'INVOICE_NUMBER_FORMAT_CONFLICT',
          `Template ${template.code} could then print the same numbers as template ${clash.code}`,
        );
      }
    }
  }

  private nextNumber(
    decision: InvoiceTemplateActor,
    series: NumberSeriesRecord,
    tx?: TransactionContext,
  ): Promise<number> {
    const scope = seriesScope(series.id);
    return this.deps.numbering.nextSequence(decision.scope, scope, series.resetPeriod, tx);
  }

  private async setNext(
    decision: InvoiceTemplateActor,
    series: NumberSeriesRecord,
    next: number,
    tx: TransactionContext,
  ): Promise<void> {
    const scope = seriesScope(series.id);
    await this.deps.numbering.setNextSequence(decision.scope, scope, series.resetPeriod, next, tx);
  }

  private async toDto(
    decision: InvoiceTemplateActor,
    series: NumberSeriesRecord,
    tx?: TransactionContext,
  ): Promise<InvoiceSeriesDto> {
    return {
      id: series.id,
      name: series.name,
      prefix: series.prefix,
      resetPeriod: series.resetPeriod,
      nextNumber: await this.nextNumber(decision, series, tx),
    };
  }

  private audit(
    decision: InvoiceTemplateActor,
    action: 'create' | 'update',
    seriesId: string,
    tx: TransactionContext,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const platform = 'scopeType' in decision;
    return this.deps.auditLog.record(
      {
        actorUserId: decision.actorUserId,
        tenantId: decision.scope.tenantId,
        officeId: decision.scope.officeId,
        scopeType: platform ? decision.scopeType : 'office',
        action: `office.invoice_number_series.${action}`,
        targetType: 'invoice_number_series',
        targetId: seriesId,
        metadata: {
          ...(platform
            ? {}
            : { actorKind: decision.actorKind, actorMembershipId: decision.actorMembershipId }),
          ...metadata,
        },
      },
      tx,
    );
  }
}
