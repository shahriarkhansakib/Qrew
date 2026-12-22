import { randomBytes } from 'node:crypto';
import type { AuditLogPort } from '../../../shared/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { TransactionContext, UnitOfWorkPort } from '../../../shared/unit-of-work.js';
import type { OfficeModuleRepositoryPort } from '../../tenancy/index.js';
import type { OfficeRef } from '../domain/commerce.js';
import {
  parseOrigin,
  type StorefrontChannelChanges,
  type StorefrontChannelRecord,
  type StorefrontChannelRepositoryPort,
} from '../domain/storefront.js';

export interface StorefrontChannelAdminDeps {
  readonly channels: StorefrontChannelRepositoryPort;
  readonly modules: Pick<OfficeModuleRepositoryPort, 'isModuleEnabled'>;
  readonly unitOfWork: UnitOfWorkPort;
  readonly auditLog: AuditLogPort;
}

function newPublishableKey(): string {
  return `pk_live_${randomBytes(24).toString('base64url')}`;
}

/**
 * Operator actions, run from the CLI and audited as `system`. No HTTP route reaches them: one
 * that does must authorize at office scope first.
 */
export class ManageStorefrontChannelsUseCase {
  constructor(private readonly deps: StorefrontChannelAdminDeps) {}

  list(): Promise<readonly StorefrontChannelRecord[]> {
    return this.deps.channels.listChannels();
  }

  async create(input: {
    readonly office: OfficeRef;
    readonly name: string;
    readonly origins: readonly string[];
    readonly dryRun: boolean;
  }): Promise<StorefrontChannelRecord | null> {
    const name = input.name.trim();
    if (!name || name.length > 100) {
      throw new ValidationError('The channel name needs 1 to 100 characters');
    }
    if (input.origins.length === 0) {
      throw new ValidationError('A channel needs at least one origin');
    }
    const allowedOrigins = [...new Set(input.origins.map(parseOrigin))];
    if (!(await this.deps.modules.isModuleEnabled(input.office, 'channels'))) {
      throw new ConflictError(
        'MODULE_NOT_ENABLED',
        'The office does not have the channels module enabled',
      );
    }
    if (input.dryRun) {
      return null;
    }
    return this.deps.unitOfWork.execute(async (tx) => {
      const channel = await this.deps.channels.insert(
        {
          tenantId: input.office.tenantId,
          officeId: input.office.officeId,
          name,
          publishableKey: newPublishableKey(),
          allowedOrigins,
        },
        tx,
      );
      await this.audit(channel, 'created', { name, allowedOrigins }, tx);
      return channel;
    });
  }

  addOrigin(id: string, origin: string): Promise<StorefrontChannelRecord> {
    const added = parseOrigin(origin);
    return this.change(id, 'origin_added', { origin: added }, (channel) =>
      channel.allowedOrigins.includes(added)
        ? null
        : { allowedOrigins: [...channel.allowedOrigins, added] },
    );
  }

  removeOrigin(id: string, origin: string): Promise<StorefrontChannelRecord> {
    return this.change(id, 'origin_removed', { origin }, (channel) => {
      if (!channel.allowedOrigins.includes(origin)) {
        throw new NotFoundError('ORIGIN_NOT_FOUND', `The channel does not allow '${origin}'`);
      }
      return { allowedOrigins: channel.allowedOrigins.filter((allowed) => allowed !== origin) };
    });
  }

  /** The old key stops working at once, so the website must be updated with the new one. */
  rotateKey(id: string): Promise<StorefrontChannelRecord> {
    return this.change(id, 'key_rotated', {}, () => ({ publishableKey: newPublishableKey() }));
  }

  disable(id: string): Promise<StorefrontChannelRecord> {
    return this.change(id, 'disabled', {}, (channel) =>
      channel.status === 'disabled' ? null : { status: 'disabled' },
    );
  }

  /** Reopens a disabled channel with the same key and origins. */
  enable(id: string): Promise<StorefrontChannelRecord> {
    return this.change(id, 'enabled', {}, (channel) =>
      channel.status === 'active' ? null : { status: 'active' },
    );
  }

  /** `apply` returning null means there is nothing to do, and nothing is audited. */
  private change(
    id: string,
    action: string,
    metadata: Record<string, unknown>,
    apply: (channel: StorefrontChannelRecord) => StorefrontChannelChanges | null,
  ): Promise<StorefrontChannelRecord> {
    return this.deps.unitOfWork.execute(async (tx) => {
      const existing = await this.deps.channels.findById(id, tx);
      if (!existing) {
        throw new NotFoundError('STOREFRONT_CHANNEL_NOT_FOUND', `No channel has the id '${id}'`);
      }
      const changes = apply(existing);
      if (!changes) {
        return existing;
      }
      const channel = await this.deps.channels.update(id, changes, tx);
      await this.audit(channel, action, metadata, tx);
      return channel;
    });
  }

  private audit(
    channel: StorefrontChannelRecord,
    action: string,
    metadata: Record<string, unknown>,
    tx: TransactionContext,
  ): Promise<void> {
    return this.deps.auditLog.record(
      {
        actorUserId: null,
        tenantId: channel.tenantId,
        officeId: channel.officeId,
        scopeType: 'office',
        action: `office.commerce.storefront_channel.${action}`,
        targetType: 'storefront_channel',
        targetId: channel.id,
        metadata: { actorKind: 'system', actorName: 'Storefront CLI', ...metadata },
      },
      tx,
    );
  }
}
