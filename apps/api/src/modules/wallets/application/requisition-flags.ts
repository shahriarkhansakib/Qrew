import { type WalletsControls, WalletsModuleConfigSchema } from '@qrew/contracts';
import type { OfficeModuleConfigReaderPort } from '../../tenancy/index.js';
import type { OfficeRef, RequisitionRecord } from '../domain/wallets.js';
import type { OfficeDecision } from './decision.js';

/** The two facts a switch can show. A fact is left out while its switch is off. */
export interface FlaggedRequisition extends RequisitionRecord {
  readonly decidedByRequester?: boolean;
  readonly approvedAboveRequest?: boolean;
}

function decidedByRequester({ requestedBy, decisions, disbursedBy }: RequisitionRecord): boolean {
  if (!requestedBy) return false;
  return (
    disbursedBy === requestedBy ||
    decisions.some((d) => d.decision === 'approve' && d.decidedBy === requestedBy)
  );
}

function approvedAboveRequest(requisition: RequisitionRecord): boolean {
  return (requisition.approvedAmountMinor ?? 0) > requisition.requestedAmountMinor;
}

export function flagRequisition(
  requisition: RequisitionRecord,
  controls: WalletsControls | undefined,
): FlaggedRequisition {
  return {
    ...requisition,
    ...(controls?.flagSelfApproval && { decidedByRequester: decidedByRequester(requisition) }),
    ...(controls?.flagApprovalAboveRequest && {
      approvedAboveRequest: approvedAboveRequest(requisition),
    }),
  };
}

export async function readControls(
  deps: { readonly moduleConfig: OfficeModuleConfigReaderPort },
  office: OfficeDecision['scope'] & OfficeRef,
): Promise<WalletsControls | undefined> {
  const entry = await deps.moduleConfig.findModuleConfig(office, 'wallets');
  return WalletsModuleConfigSchema.parse(entry?.config ?? {}).controls;
}
