# `cli` — Agent Guide

Operator commands that run against the database directly: onboarding, super admin bootstrap, reset and demo seed.

## What

- [bootstrap-super-admin.ts](bootstrap-super-admin.ts), [reset-db.ts](reset-db.ts), [seed-demo.ts](seed-demo.ts).
- [onboard.ts](onboard.ts): creates one shop.

  ```
  pnpm --filter @qrew/api onboard --tenant-name "Rahim Traders" --tenant-slug rahim-traders --office-name "Main Shop" --office-slug main-shop --currency BDT --owner-email owner@example.com --owner-name Rahim --template ecommerce-basic [--dry-run]
  ```

- [onboarding/](onboarding/): `run-onboard.ts` (flags and wiring), `onboard-shop.ts` (the use case), `setup-email.ts` (new-owner setup email template), `template.ts` (Zod schema and loader).
- [templates/](templates/): one JSON file per template, `{ modules[], roles[{ key, name, scope, permissions[] }], fields[{ entity, key, label, type, required, options }] }`.

## How

- **All or nothing:** flags and the whole template are validated first, then one `UnitOfWork` writes the tenant, owner, office, currency, modules, roles, fields and audit events.
- **Re-run:** the same tenant slug, owner and office slug answers `already_exists` and writes nothing. Any other use of a taken tenant slug fails.
- **Owner:** a new account gets a random password nobody sees, then a `"Set up your Qrew account"` email naming the shop after the commit (`withResetPasswordEmailFormatter` scopes the template around `requestPasswordReset`; `setupEmail: failed` means they use "Forgot password"; the link lasts an hour). An existing verified account is reused. An unverified account or a platform administrator is refused.
- **Templates:** list permission keys one by one; a key that is unknown, inactive or not allowed for the role's scope fails. A new catalog key is not added to existing templates.
- **Tests:** `onboarding/template.test.ts` and `apps/api/tests/integration/onboard-cli.integration.test.ts`.

## Why

- **Copies, not references:** template content becomes ordinary rows, so editing or deleting a template changes no office.
- **Its own use case:** the tenancy, role and field use cases each open a transaction, so they cannot be combined atomically. A rule added to one of them must be checked here too.
- **No printed password or link:** command output ends up in shell history and logs.

## Guardrails

- Update this file in the same change whenever you add or change a command, flag or rule here.
- Never print secrets, tokens or passwords.
