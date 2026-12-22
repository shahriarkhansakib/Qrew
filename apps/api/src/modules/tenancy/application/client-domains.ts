import {
  HostnameSchema,
  type PublicHostDto,
  type TenantBrandUpdate,
  TenantBrandUpdateSchema,
} from '@qrew/contracts';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import { asTenantId, type TenantId } from '../../authz/index.js';
import type {
  ClientDomainRecord,
  ClientDomainRepositoryPort,
  DomainProbePort,
} from '../domain/client-domains.js';
import type { TenancyRepositoryPort } from '../domain/tenancy.js';
import type { ActiveClientOrigins } from './active-client-origins.js';

export interface ClientDomainServiceDeps {
  readonly domains: ClientDomainRepositoryPort;
  readonly tenants: Pick<TenancyRepositoryPort, 'findTenantBySlug'>;
  readonly probe: DomainProbePort;
  readonly origins: Pick<ActiveClientOrigins, 'invalidate'>;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
  readonly webPublicOrigin: string;
  /** Qrew's own hosts, which no tenant may claim. */
  readonly reservedHostnames: readonly string[];
}

/**
 * Client addresses and brands. Only the platform team changes them, through the `domains` CLI, so
 * audit entries are platform entries without an acting user.
 */
export class ClientDomainService {
  constructor(private readonly deps: ClientDomainServiceDeps) {}

  list(): Promise<readonly ClientDomainRecord[]> {
    return this.deps.domains.list();
  }

  async add(input: {
    readonly tenantSlug: string;
    readonly hostname: string;
  }): Promise<ClientDomainRecord> {
    const hostname = this.hostname(input.hostname);
    if (this.deps.reservedHostnames.includes(hostname)) {
      throw new ValidationError(`'${hostname}' is one of Qrew's own addresses`);
    }
    const tenantId = await this.tenantId(input.tenantSlug);

    await this.deps.unitOfWork.execute(async (tx) => {
      const target = { tenantId, hostname };
      const added =
        (await this.deps.domains.insertPending(target, tx)) ||
        (await this.deps.domains.reusePending(target, tx));
      if (!added) {
        throw new ConflictError('DOMAIN_TAKEN', `'${hostname}' is already registered`);
      }
      await this.audit(tx, tenantId, 'tenant.domain.added', hostname);
    });
    return this.existing(hostname);
  }

  /** Activates the address when the probe passes. A failed check never deactivates one. */
  async check(input: {
    readonly hostname: string;
  }): Promise<{ readonly domain: ClientDomainRecord; readonly passed: boolean }> {
    const domain = await this.registered(input.hostname);
    const outcome = await this.deps.probe.probe(domain.hostname);
    const result = outcome.ok ? 'ok' : outcome.reason;

    await this.deps.unitOfWork.execute(async (tx) => {
      const recorded = await this.deps.domains.recordCheck(
        {
          id: domain.id,
          tenantId: domain.tenantId,
          passed: outcome.ok,
          result,
          checkedAt: new Date(),
        },
        tx,
      );
      if (!recorded) {
        throw new ConflictError('DOMAIN_CHANGED', 'The address changed while it was checked');
      }
      await this.audit(tx, domain.tenantId, 'tenant.domain.checked', domain.hostname, {
        passed: outcome.ok,
        result,
      });
    });
    this.deps.origins.invalidate();
    return { domain: await this.existing(domain.hostname), passed: outcome.ok };
  }

  async setPrimary(input: { readonly hostname: string }): Promise<ClientDomainRecord> {
    const domain = await this.existing(this.hostname(input.hostname));
    await this.deps.unitOfWork.execute(async (tx) => {
      const moved = await this.deps.domains.setPrimary(
        { tenantId: domain.tenantId, id: domain.id },
        tx,
      );
      if (!moved) {
        throw new ConflictError('DOMAIN_NOT_ACTIVE', 'Only an active address can be primary');
      }
      await this.audit(tx, domain.tenantId, 'tenant.domain.primary_set', domain.hostname);
    });
    return this.existing(domain.hostname);
  }

  async remove(input: { readonly hostname: string }): Promise<ClientDomainRecord> {
    const domain = await this.registered(input.hostname);
    await this.deps.unitOfWork.execute(async (tx) => {
      const removed = await this.deps.domains.markRemoved(
        { tenantId: domain.tenantId, id: domain.id },
        tx,
      );
      if (!removed) {
        throw new ConflictError('DOMAIN_CHANGED', 'The address changed while it was removed');
      }
      await this.audit(tx, domain.tenantId, 'tenant.domain.removed', domain.hostname);
    });
    this.deps.origins.invalidate();
    return this.existing(domain.hostname);
  }

  async setBrand(input: {
    readonly tenantSlug: string;
    readonly brand: TenantBrandUpdate;
  }): Promise<void> {
    const parsed = TenantBrandUpdateSchema.safeParse(input.brand);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid brand: a name of up to 100 characters and https URLs are accepted',
      );
    }
    if (Object.values(parsed.data).every((value) => value === undefined)) {
      throw new ValidationError('Nothing to change: give a name, logo or icon');
    }
    const tenantId = await this.tenantId(input.tenantSlug);
    await this.deps.unitOfWork.execute(async (tx) => {
      await this.deps.domains.updateBrand(tenantId, parsed.data, tx);
      await this.deps.auditLog.record(
        {
          actorUserId: null,
          tenantId,
          scopeType: 'platform',
          action: 'tenant.brand.updated',
          targetType: 'tenant',
          targetId: tenantId,
          metadata: { ...parsed.data },
        },
        tx,
      );
    });
  }

  /** The same answer for unknown, pending, removed and malformed hosts. */
  async lookupPublicHost(hostname: string): Promise<PublicHostDto> {
    const parsed = HostnameSchema.safeParse(hostname);
    const host = parsed.success ? await this.deps.domains.findPublicHost(parsed.data) : null;
    if (!host) {
      throw new NotFoundError();
    }
    return host;
  }

  /** Where links for this tenant's people point: its primary address, else Qrew's own. */
  async tenantPublicOrigin(tenantId: TenantId): Promise<string> {
    const primary = await this.deps.domains.findPrimaryHostname(tenantId);
    return primary ? `https://${primary}` : this.deps.webPublicOrigin;
  }

  /** An address that is pending or active. */
  private async registered(value: string): Promise<ClientDomainRecord> {
    const domain = await this.existing(this.hostname(value));
    if (domain.status === 'removed') {
      throw new ConflictError('DOMAIN_REMOVED', `'${domain.hostname}' is removed; add it again`);
    }
    return domain;
  }

  private hostname(value: string): string {
    const parsed = HostnameSchema.safeParse(value);
    if (!parsed.success) {
      throw new ValidationError('Expected a host name such as app.example.com');
    }
    return parsed.data;
  }

  private async tenantId(slug: string): Promise<TenantId> {
    const tenant = await this.deps.tenants.findTenantBySlug(slug);
    if (!tenant) {
      throw new NotFoundError('TENANT_NOT_FOUND', `No tenant has the slug '${slug}'`);
    }
    return asTenantId(tenant.id);
  }

  private async existing(hostname: string): Promise<ClientDomainRecord> {
    const domain = await this.deps.domains.findByHostname(hostname);
    if (!domain) {
      throw new NotFoundError('DOMAIN_NOT_FOUND', `'${hostname}' is not registered`);
    }
    return domain;
  }

  private audit(
    tx: TransactionContext,
    tenantId: TenantId,
    action: string,
    hostname: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    return this.deps.auditLog.record(
      {
        actorUserId: null,
        tenantId,
        scopeType: 'platform',
        action,
        targetType: 'tenant_domain',
        targetId: hostname,
        ...(metadata ? { metadata } : {}),
      },
      tx,
    );
  }
}
