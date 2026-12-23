import { describe, expect, it, vi } from 'vitest';
import type { AuditLogPort } from '../../../shared/audit.js';
import type { UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { asUserId } from '../../authn/index.js';
import { asOfficeId, asTenantId } from '../../authz/index.js';
import type {
  OfficeCurrencyRelabelPort,
  OfficeSettingsRepositoryPort,
} from '../domain/commerce.js';
import {
  type CurrencyChangeActor,
  GetPlatformOfficeCurrencyUseCase,
  UpdateOfficeCurrencyUseCase,
} from './office-settings.js';

const TENANT_ID = asTenantId('01900000-0000-7000-8000-000000000001');
const OFFICE_ID = asOfficeId('01900000-0000-7000-8000-000000000002');
const ADMIN_USER_ID = asUserId('01900000-0000-7000-8000-000000000003');

const platformActor: CurrencyChangeActor = {
  scopeType: 'platform',
  actorUserId: ADMIN_USER_ID,
  actorMembershipId: null,
  scope: { tenantId: TENANT_ID, officeId: OFFICE_ID },
};

function makeDeps(options?: {
  granted?: readonly ('settings' | 'products')[];
  officeExists?: boolean;
  currentCurrency?: string | null;
  hasAnyAmount?: boolean;
}) {
  const modules = {
    findOfficeModuleConfig: vi.fn().mockResolvedValue(
      options?.officeExists === false
        ? null
        : {
            tenantId: TENANT_ID,
            officeId: OFFICE_ID,
            tenantGranted: options?.granted ?? ['settings'],
            granted: options?.granted ?? ['settings'],
            enabled: [],
          },
    ),
  };
  const officeSettings: Pick<
    OfficeSettingsRepositoryPort,
    'findCurrency' | 'lockCurrencyForUpdate' | 'updateCurrency'
  > = {
    findCurrency: vi
      .fn()
      .mockResolvedValue(options?.currentCurrency === undefined ? 'BDT' : options.currentCurrency),
    lockCurrencyForUpdate: vi
      .fn()
      .mockResolvedValue(options?.currentCurrency === undefined ? 'BDT' : options.currentCurrency),
    updateCurrency: vi.fn().mockResolvedValue(undefined),
  };
  const relabel: OfficeCurrencyRelabelPort = {
    hasAnyAmount: vi.fn().mockResolvedValue(options?.hasAnyAmount ?? false),
    hasRecordedMoneyIn: vi.fn().mockResolvedValue(false),
    relabelStoredCurrencies: vi.fn().mockResolvedValue(undefined),
  };
  const unitOfWork: UnitOfWorkPort = {
    execute: vi.fn((fn) => fn({} as never)),
    executeWithAdvisoryLock: vi.fn((_key, fn) => fn({} as never)),
  };
  const auditLog: AuditLogPort = {
    record: vi.fn().mockResolvedValue(undefined),
  };
  return { modules, officeSettings, relabel, unitOfWork, auditLog };
}

describe('UpdateOfficeCurrencyUseCase', () => {
  describe('happy paths', () => {
    it('relabels same-decimal currency even when amounts exist and audits old and new currency', async () => {
      const deps = makeDeps({ currentCurrency: 'BDT', hasAnyAmount: true });
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      const result = await useCase.execute({ actor: platformActor, currency: 'USD' });

      expect(result).toEqual({ currency: 'USD', minorUnits: 2 });
      expect(deps.relabel.hasAnyAmount).not.toHaveBeenCalled();
      expect(deps.officeSettings.updateCurrency).toHaveBeenCalledWith(
        platformActor.scope,
        'USD',
        expect.anything(),
      );
      expect(deps.relabel.relabelStoredCurrencies).toHaveBeenCalledWith(
        platformActor.scope,
        'USD',
        expect.anything(),
      );
      expect(deps.auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'office.currency.updated',
          scopeType: 'platform',
          metadata: { oldCurrency: 'BDT', newCurrency: 'USD' },
        }),
        expect.anything(),
      );
    });

    it('allows changing decimal count when the office has no recorded amounts', async () => {
      const deps = makeDeps({ currentCurrency: 'BDT', hasAnyAmount: false });
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      const result = await useCase.execute({ actor: platformActor, currency: 'JPY' });

      expect(result).toEqual({ currency: 'JPY', minorUnits: 0 });
      expect(deps.relabel.hasAnyAmount).toHaveBeenCalledTimes(1);
      expect(deps.officeSettings.updateCurrency).toHaveBeenCalledTimes(1);
      expect(deps.relabel.relabelStoredCurrencies).toHaveBeenCalledTimes(1);
    });
  });

  describe('edge cases', () => {
    it('does nothing and writes no audit log when choosing the current currency', async () => {
      const deps = makeDeps({ currentCurrency: 'BDT' });
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      const result = await useCase.execute({ actor: platformActor, currency: 'BDT' });

      expect(result).toEqual({ currency: 'BDT', minorUnits: 2 });
      expect(deps.officeSettings.updateCurrency).not.toHaveBeenCalled();
      expect(deps.relabel.relabelStoredCurrencies).not.toHaveBeenCalled();
      expect(deps.auditLog.record).not.toHaveBeenCalled();
    });
  });

  describe('error cases', () => {
    it('refuses changing decimal count when the office has recorded amounts', async () => {
      const deps = makeDeps({ currentCurrency: 'BDT', hasAnyAmount: true });
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      await expect(
        useCase.execute({ actor: platformActor, currency: 'JPY' }),
      ).rejects.toMatchObject({
        code: 'CURRENCY_DECIMALS_LOCKED',
        statusCode: 409,
      });
      expect(deps.officeSettings.updateCurrency).not.toHaveBeenCalled();
      expect(deps.relabel.relabelStoredCurrencies).not.toHaveBeenCalled();
      expect(deps.auditLog.record).not.toHaveBeenCalled();
    });

    it('refuses unknown currency codes with validation error', async () => {
      const deps = makeDeps();
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      await expect(
        useCase.execute({ actor: platformActor, currency: 'ZZZ' }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        statusCode: 422,
      });
    });

    it('refuses platform change when settings module is not granted', async () => {
      const deps = makeDeps({ granted: ['products'] });
      const useCase = new UpdateOfficeCurrencyUseCase(
        deps.modules,
        deps.officeSettings,
        deps.relabel,
        deps.unitOfWork,
        deps.auditLog,
      );

      await expect(
        useCase.execute({ actor: platformActor, currency: 'USD' }),
      ).rejects.toMatchObject({
        code: 'MODULE_NOT_GRANTED',
        statusCode: 403,
      });
    });

    it('answers 404 when the office does not exist', async () => {
      const deps = makeDeps({ officeExists: false });
      const useCase = new GetPlatformOfficeCurrencyUseCase(deps.modules, deps.officeSettings);

      await expect(useCase.execute(platformActor.scope)).rejects.toMatchObject({
        code: 'OFFICE_NOT_FOUND',
        statusCode: 404,
      });
    });
  });
});
