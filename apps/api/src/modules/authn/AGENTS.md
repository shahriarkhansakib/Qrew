# `modules/authn` — Agent Guide

Who the caller is: accounts, passwords, sessions, email verification and two-factor, built on Better Auth ([ADR-0002](../../../../../docs/adr/0002-authn-and-authz-separation.md)).

## What

- [domain/](domain/AGENTS.md): `AuthenticatedIdentity` and the ports other modules use.
- [http/](http/AGENTS.md): `/api/auth/*`, `GET /api/v1/me`, the session guard, the origin check and the client address.
- [infrastructure/](infrastructure/AGENTS.md): the Better Auth setup, its tables, and the two-factor check on every sign-in.
- [index.ts](index.ts): all that other modules may import.

## How

- Better Auth answers `/api/auth/*`. Everything else asks `SessionResolverPort` who is calling.
- Tenant-local members do not live here: they have their own sessions in `modules/tenancy` ([ADR-0007](../../../../../docs/adr/0007-tenant-scoped-member-identities-and-subplatform.md)). The company sign-in page checks a linked account through `AccountCredentialsPort`.
- Password and profile changes are reported through callbacks that the container connects.

## Why

- What a person may do changes per tenant and office; who they are does not. Keeping them apart means that losing one role never signs a person out everywhere.

## Guardrails

- Never import `authz`, `tenancy` or `platform-admin`, and never put a role, tenant or permission on the identity.
- Never turn on Better Auth's `organization` or `admin` plugins, or its session cookie cache.
- Read the guide of the layer you change; they hold the details.
