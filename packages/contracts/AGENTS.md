# `packages/contracts` — Agent Guide

The shape of every API request and response, as Zod v4 schemas shared by the API and the web app.

## What

- One file per area in [src/](src/), all exported from [src/index.ts](src/index.ts). [src/common.ts](src/common.ts) holds ids, pagination and the one error shape.
- Shared constants that are part of the contract, such as module keys, status values and default labels.

## How

- Name a schema `XRequestSchema` or `XDtoSchema` and export its inferred type beside it.
- Use `UuidV7Schema` for every record id: the access tests find ids in a body by it.
- Money is an integer in minor units. Invoice numbers with exact decimals are strings.
- The API uses the schemas in its OpenAPI routes, so `/api/openapi.json` always matches the code.

## Why

- One definition validates the request, types both sides and documents the route.
- The frontend prototype (`wiring.qrew`) copies these files word for word, so a change here reaches a strict client.

## Guardrails

- Zod only: `pnpm lint:arch` refuses Drizzle, `pg`, Hono, Better Auth, Next.js and React. Leave Node built-ins out too, since the web app runs this code in the browser.
- No business rule and no permission check. A schema says what is well-formed, not what is allowed.
- Changing or removing a field needs its counterpart in wiring merged right after it. Adding an optional one is safe for requests, but a strict client can refuse a new response field.
