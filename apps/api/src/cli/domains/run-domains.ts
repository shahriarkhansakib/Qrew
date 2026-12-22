import { parseArgs } from 'node:util';
import type { AppContainer } from '../../composition/container.js';
import type { ClientDomainRecord } from '../../modules/tenancy/index.js';
import { ValidationError } from '../../shared/errors.js';

const USAGE = {
  add: 'add <tenant-slug> <hostname>',
  check: 'check <hostname>',
  primary: 'primary <hostname>',
  remove: 'remove <hostname>',
  brand: 'brand <tenant-slug> [--name <text>] [--logo <url>] [--icon <url>]',
  list: 'list',
} as const;

type Command = keyof typeof USAGE;

const FLAGS = {
  name: { type: 'string' },
  logo: { type: 'string' },
  icon: { type: 'string' },
} as const;

export interface DomainsResult {
  readonly command: Command;
  readonly domains: readonly Omit<ClientDomainRecord, 'id' | 'tenantId'>[];
  /** `check` only: whether this check passed. */
  readonly passed?: boolean;
  readonly reminder?: string;
}

function summary({ id: _id, tenantId: _tenantId, ...domain }: ClientDomainRecord) {
  return domain;
}

function parse(argv: readonly string[]) {
  // Some pnpm versions pass the `--` separator through.
  const args = argv[0] === '--' ? argv.slice(1) : [...argv];
  const command = Object.keys(USAGE).find((name) => name === args[0]) as Command | undefined;
  if (!command) {
    throw new ValidationError(`Expected one of: ${Object.values(USAGE).join(' | ')}`);
  }
  let parsed: ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({
      args: args.slice(1),
      options: FLAGS,
      strict: true,
      allowPositionals: true,
    });
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid arguments');
  }
  const { positionals, values } = parsed;
  // Every `<…>` outside a `[flag]` is a positional argument.
  const required = USAGE[command]
    .split(' ')
    .filter((part) => part.startsWith('<') && !part.endsWith(']')).length;
  if (positionals.length !== required) {
    throw new ValidationError(`Usage: ${USAGE[command]}`);
  }
  if (command !== 'brand' && Object.keys(values).length > 0) {
    throw new ValidationError('--name, --logo and --icon are only for `brand`');
  }
  return { command, positionals, values };
}

/** An empty value clears the field. */
function field(value: string | undefined): string | null | undefined {
  return value === '' ? null : value;
}

export async function runDomains(
  argv: readonly string[],
  deps: { readonly container: AppContainer },
): Promise<DomainsResult> {
  const { command, positionals, values } = parse(argv);
  const [first = '', second = ''] = positionals;
  const { clientDomains } = deps.container;

  switch (command) {
    case 'list':
      return { command, domains: (await clientDomains.list()).map(summary) };
    case 'add': {
      const domain = await clientDomains.add({ tenantSlug: first, hostname: second });
      return { command, domains: [summary(domain)] };
    }
    case 'check': {
      const { domain, passed } = await clientDomains.check({ hostname: first });
      return { command, passed, domains: [summary(domain)] };
    }
    case 'primary':
      return { command, domains: [summary(await clientDomains.setPrimary({ hostname: first }))] };
    case 'remove': {
      const domain = await clientDomains.remove({ hostname: first });
      return {
        command,
        domains: [summary(domain)],
        reminder: `Now delete ${domain.hostname} from the Vercel project and delete its DNS record. A record left behind is how an abandoned domain gets taken over.`,
      };
    }
    case 'brand': {
      await clientDomains.setBrand({
        tenantSlug: first,
        brand: {
          displayName: field(values.name),
          logoUrl: field(values.logo),
          iconUrl: field(values.icon),
        },
      });
      return { command, domains: [] };
    }
  }
}
