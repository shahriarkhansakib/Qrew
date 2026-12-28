# `src/composition` — Agent Guide

The composition root: the one place that knows which class implements which port.

## What

- [container.ts](container.ts): `createContainer(env, overrides)` builds every repository, adapter and use case and returns them as `AppContainer`. `close()` waits for background work, then closes the error tracker and the pool.
- [office-currency-relabel-adapter.ts](office-currency-relabel-adapter.ts): reads and updates money tables of several modules at once, which no single module may do.
- [old-records-adapter.ts](old-records-adapter.ts): deletes old audit entries, sessions, reset links and idempotency keys. Never add a table that holds money history.

## How

- Dependencies are passed to constructors by hand, in the order they are needed. There is no framework and nothing is looked up by name.
- A new use case: create it here, add it to `AppContainer`, and take it from the container in `src/app.ts`.
- `ContainerOverrides` replaces mail, storage, clocks, probes and the password hasher. Tests use it, and `null` storage means "not configured".

## Why

- Modules see each other's ports only, so a cycle between two of them would show up here, and nowhere else.
- Plain construction makes a missing dependency a type error.

## Guardrails

- No logic: an `if` about business belongs in a use case.
- An adapter goes here only when it needs the tables of more than one module. It is the exception, not a shortcut.
- `container.ts` is exempt from the size limit, because it is a list.
