# `packages/config` — Agent Guide

Settings that every workspace shares: TypeScript presets and the import rules of the architecture.

## What

- [typescript/](typescript/): `base.json`, and `node.json` and `nextjs.json` on top of it.
- [eslint/index.mjs](eslint/index.mjs): the import boundaries that `pnpm lint:arch` checks. The rules are listed in [arch-boundaries.md](../../.agents/rules/arch-boundaries.md).

## How

- ESLint checks imports only. Formatting and all other lint rules are Biome's ([ADR-0005](../../docs/adr/0005-biome-turborepo-and-git-hooks.md)), in the root `biome.json`.
- Each rule is a list of forbidden imports for a set of files, with a message that says where the code belongs. Write the message for the person who hits it.
- To test a rule, add a forbidden import, run `pnpm lint:arch`, and take it out again.

## Why

- A boundary that is only written down is crossed within a month; one that fails CI is not.
- Two tools with one job each stay fast and never disagree about style.

## Guardrails

- Loosening a boundary changes the architecture: ask the owner first.
- No runtime dependency and no application code here.
