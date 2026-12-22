# `cli` — Agent Guide

Operator commands that run against the database directly: onboarding, template roles, sample data, super admin bootstrap, reset and demo seed.

## What

- [bootstrap-super-admin.ts](bootstrap-super-admin.ts), [reset-db.ts](reset-db.ts), [seed-demo.ts](seed-demo.ts).
- [onboard.ts](onboard.ts): creates one shop.

  ```
  pnpm --filter @qrew/api onboard --tenant-name "Rahim Traders" --tenant-slug rahim-traders --office-name "Main Shop" --office-slug main-shop --currency BDT --owner-email owner@example.com --owner-name Rahim --template ecommerce-basic [--dry-run]
  ```

- [add-template-roles.ts](add-template-roles.ts): brings one office of an existing shop up to its template's roles.

  ```
  pnpm --filter @qrew/api exec tsx src/cli/add-template-roles.ts --tenant-slug test-shop --office-slug main --template ecommerce-basic [--dry-run]
  ```

- [seed-sample-catalog.ts](seed-sample-catalog.ts): fills a test shop with fictional products, stock, clients and orders ([sample-seed/](sample-seed/)).

  ```
  pnpm --filter @qrew/api exec tsx src/cli/seed-sample-catalog.ts --tenant-slug test-shop --office-slug main (--confirm | --dry-run)
  ```

- [storefront-channel.ts](storefront-channel.ts) ([storefront/](storefront/)): the website channels of the [Storefront API](../../../../docs/storefront-integration.md).

  ```
  pnpm --filter @qrew/api exec tsx src/cli/storefront-channel.ts create --tenant-slug test-shop --office-slug main --name "Shop website" --origin https://shop.example.com [--dry-run]
  pnpm --filter @qrew/api exec tsx src/cli/storefront-channel.ts list | add-origin | remove-origin | rotate-key | disable | enable [--id <id>] [--origin <origin>]
  ```

- [domains.ts](domains.ts) ([domains/](domains/)): client addresses and brands ([Add a client domain](../../../../docs/deployment.md#add-a-client-domain)).

  ```
  pnpm --filter @qrew/api domains add <tenant-slug> <hostname>
  pnpm --filter @qrew/api domains check | primary | remove <hostname>
  pnpm --filter @qrew/api domains brand <tenant-slug> [--name <text>] [--logo <url>] [--icon <url>]
  pnpm --filter @qrew/api domains list
  ```

- [onboarding/](onboarding/): `run-onboard.ts` (flags and wiring), `onboard-shop.ts` (the use case), `setup-email.ts` (new-owner setup email template), `template.ts` (Zod schema and loader).
- [templates/](templates/): one JSON file per template, `{ modules[], roles[{ key, name, scope, permissions[] }], fields[{ entity, key, label, type, required, options, public }] }`. `public` (default `false`) lets the Storefront API show a product field.

## How

- **All or nothing:** flags and the whole template (including atomic module keys and dependencies from `@qrew/contracts`) are validated first, then one `UnitOfWork` writes the tenant, owner, office, currency, module grants (`tenant_module_grants`, `office_module_grants`, `office_modules`), roles, fields and audit events.
- **Re-run:** the same tenant slug, owner and office slug answers `already_exists` and writes nothing. Any other use of a taken tenant slug fails.
- **Owner:** a new account gets a random password nobody sees, then a `"Set up your Qrew account"` email naming the shop after the commit (`withResetPasswordEmailFormatter` scopes the template around `requestPasswordReset`; `setupEmail: failed` means they use "Forgot password"; the link lasts an hour). An existing verified account is reused. An unverified account or a platform administrator is refused.
- **Templates:** list permission keys one by one; a key that is unknown, inactive or not allowed for the role's scope fails. A new catalog key is not added to existing templates.
- **Staff:** `staff` is a tenant role with no permissions, for people who only work in an office. Office roles in the template hold `office.profile.read`; without it a member sees no office. Never give `staff` a permission: a tenant role reaches every office.
- **Adding roles:** creates the template roles that are missing and adds `office.profile.read` to existing template office roles of that office. It changes no other permission. A `staff` role that already holds permissions is reported as `has_extra_permissions`; review it before inviting anyone with it. One transaction, audited, safe to re-run.
- **Sample seed:** refused unless the tenant slug is in `SAMPLE_SEED_TENANTS` (comma-separated, default `test-shop`) and `--confirm` or `--dry-run` is given. It runs the commerce use cases as the tenant owner, after one `office.sample_data.seed_started` audit event with a `system` actor. A product is skipped when any of its SKUs is in use, a customer when the phone is, an order when its customer has one with the same `[sample-seed #NN]` note. Each record is its own transaction, so an interrupted run can leave an order short of its status.
- **Storefront channels:** `--origin` repeats on `create`. Origins are exact (`https`, or `http` for localhost). Every change is audited with a `system` actor. A channel is disabled, never deleted; `enable` reopens it with the same key.
- **Domains:** `check` activates only when the `CNAME` is one of `CLIENT_DOMAIN_CNAME_TARGETS` and HTTPS answers with a valid certificate; a failed check never deactivates. `remove` prints the Vercel and DNS reminder. Every change is audited (`platform` scope, no actor).
- **Tests:** `apps/api/tests/integration/client-domains.integration.test.ts`, `apps/api/tests/integration/storefront.integration.test.ts`, `apps/api/tests/integration/launch-cli.integration.test.ts`, `onboarding/template.test.ts` and `apps/api/tests/integration/onboard-cli.integration.test.ts`.

## Why

- **Copies, not references:** template content becomes ordinary rows, so editing or deleting a template changes no office.
- **Its own use case:** the tenancy, role and field use cases each open a transaction, so they cannot be combined atomically. A rule added to one of them must be checked here too.
- **No printed password or link:** command output ends up in shell history and logs.

## Guardrails

- Update this file in the same change whenever you add or change a command, flag or rule here.
- Never print secrets, tokens or passwords.
