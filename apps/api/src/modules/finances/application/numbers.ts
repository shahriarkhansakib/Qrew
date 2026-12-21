import { type ModuleNumberingConfig, parseModuleConfig } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingService } from '../../numbering/index.js';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import type { OfficeDecision } from './decision.js';

export interface NumberDeps {
  readonly moduleConfig: OfficeModuleConfigReaderPort;
  readonly numbering: NumberingService;
}

const PAYMENT_NUMBER = { scope: 'payments', format: 'MR-{SEQ:4}' } as const;

/**
 * Takes the next money-receipt number in the caller's transaction. The office's `finances`
 * `numbering` config wins; without a format the default is `MR-{SEQ:4}`, keeping the configured
 * prefix and reset period.
 */
export async function takePaymentNumber(
  deps: NumberDeps,
  office: OfficeDecision['scope'],
  isUsed: (number: string) => Promise<boolean>,
  tx: TransactionContext,
): Promise<string> {
  const entry = await deps.moduleConfig.findModuleConfig(office, 'finances', tx);
  const config = parseModuleConfig('finances', entry?.config ?? {}) as {
    numbering?: ModuleNumberingConfig;
  };
  const { numbering } = config;
  const taken = await deps.numbering.take(
    office,
    {
      scope: PAYMENT_NUMBER.scope,
      format: numbering?.format ?? PAYMENT_NUMBER.format,
      resetPeriod: numbering?.resetPeriod,
      prefix: numbering?.prefix,
      isUsed,
    },
    tx,
  );
  return taken.number;
}
