import { type ModuleNumberingConfig, parseModuleConfig } from '@qrew/contracts';
import type { TransactionContext } from '../../../shared/unit-of-work.js';
import type { NumberingService } from '../../numbering/index.js';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import type { OfficeDecision } from './decision.js';

export interface NumberDeps {
  readonly moduleConfig: OfficeModuleConfigReaderPort;
  readonly numbering: NumberingService;
}

const KINDS = {
  requisition: { moduleKey: 'wallets', scope: 'requisitions', format: 'REQ-{SEQ:4}' },
  expense: { moduleKey: 'expenses', scope: 'expenses', format: 'EXP-{SEQ:4}' },
} as const;

/**
 * Takes the next requisition or expense number in the caller's transaction. The office's
 * `numbering` module config wins; without a format the default is used (`REQ-{SEQ:4}`,
 * `EXP-{SEQ:4}`), keeping the configured prefix and reset period.
 */
export async function takeNumber(
  deps: NumberDeps,
  kind: keyof typeof KINDS,
  office: OfficeDecision['scope'],
  isUsed: (number: string) => Promise<boolean>,
  tx: TransactionContext,
): Promise<string> {
  const { moduleKey, scope, format } = KINDS[kind];
  const entry = await deps.moduleConfig.findModuleConfig(office, moduleKey, tx);
  const config = parseModuleConfig(moduleKey, entry?.config ?? {}) as {
    numbering?: ModuleNumberingConfig;
  };
  const numbering = config.numbering;
  const taken = await deps.numbering.take(
    office,
    {
      scope,
      format: numbering?.format ?? format,
      resetPeriod: numbering?.resetPeriod,
      prefix: numbering?.prefix,
      isUsed,
    },
    tx,
  );
  return taken.number;
}
