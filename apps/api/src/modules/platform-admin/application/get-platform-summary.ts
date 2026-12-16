import type { PlatformSummaryRecord, PlatformTenantOversightPort } from '../domain/oversight.js';

export class GetPlatformSummaryUseCase {
  constructor(private readonly tenantOversight: PlatformTenantOversightPort) {}

  async execute(): Promise<PlatformSummaryRecord> {
    return this.tenantOversight.getPlatformSummary();
  }
}
