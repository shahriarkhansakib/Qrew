# ADR-0011: Separate Tenant and Office Access, Ownership, Module Stages and Office Currency

- **Date:** 2026-12-22
- **Status:** accepted
- **Deciders:** Project Owner

> Supersedes the parts of ADR-0006, ADR-0007, ADR-0008 and ADR-0010 listed in "What this replaces".

## Context

Office access was decided by merging tenant roles and office roles, so a tenant admin could act in every office without being a member. System roles were typed by hand and fell behind the permission catalog (the tenant owner lacked the wallet, requisition and expense keys). `office_config` was treated as a parent of other modules, although it is only a switch. The platform team could not do most office setup for a client. Currency could be set only when an office was created.

The owner settled the points below on 2026-12-22. Points marked **(default)** were not asked about; they are the chosen default and the owner may change them.

## Decision

### 1. Two separate scopes

- **Membership decides where a person can go. A role decides what they can do there.**
- Tenant routes read **tenant roles only**. Office routes read **office roles only**, through an active office assignment. Neither scope ever adds permissions to the other.
- A tenant owner or admin has no access inside an office until they are a member of that office.
- One person may hold a tenant role and office roles. The client shows a switch between the tenant interface and the office workspace for them.
- A tenant role is optional: a person invited by an office has no tenant role and cannot open the tenant interface.
- For now the tenant interface shows no office business numbers: only the office list, status and owner. Company-wide reports (all-office financials, status, logs) come in a later phase, as read-only totals behind their own tenant keys, never by reusing office keys. **(default)**

### 2. Roles

- Only two built-in customer roles: **Tenant Owner** and **Office Owner**. Each holds every active permission of its own scope, derived from the permission catalog, so new keys are included automatically.
- `tenant_admin`, `office_manager` and `office_member` stop being built-in. Admin, moderator, manager and similar are custom roles.
- A custom tenant role holds tenant keys only; a custom office role holds office keys only. It may hold almost every key, and any member of that scope may be given it.
- **Owner-only actions, never grantable to a custom role:** transfer ownership; suspend, remove or change an owner; assign an office owner; archive an office.

### 3. Ownership

- Every tenant has exactly one owner, and every office has exactly one owner. The database allows at most one active owner per office.
- A new office starts with **no owner** and shows that state until the first assignment. The creator is not made its owner.
- The Tenant Owner sees every office in the office list and assigns **himself or someone else** as its owner. Only after assigning himself can he enter.
- The current Office Owner or the Tenant Owner may move ownership. The old owner loses the owner role in the same transaction and stays an office member without a role. **(default for what remains)**
- An owner cannot be suspended or removed until ownership has moved. **(default)**
- Only the Tenant Owner archives an office. **(default)**
- Every ownership change is audited.

### 4. Joining an office

- An office can invite a person directly. That person joins only that office, with an office role and no tenant role.
- The tenant side assigns office owners, and can also add any person of the tenant (the actor included) to any office with one of that office's roles. This needs the tenant key `tenant.office.member.assign`, which custom tenant roles may hold; the Tenant Owner has it as part of every tenant key. It never makes anyone Office Owner, and every addition is audited with who added whom. **(default for the role limit: any office role except Office Owner)**
- Because a tenant role holds no office keys, the delegation limit cannot apply to this key: whoever holds it can reach any office's strongest custom role. Give it only to roles trusted that far.

### 5. Module stages

| Stage | Who can set it up | What the client sees |
| :--- | :--- | :--- |
| Not granted | Nobody | Nothing |
| Granted | Platform team, from the module's configure page | Nothing |
| Granted and enabled | Platform team, plus the client where allowed (section 6) | The module's page |

- Granting does not enable. Only the platform grants and enables; the client's own module switch (`allowModuleToggle`) and Modules page are removed.
- Access to a client page needs the permission **and** an enabled module. A module that is only granted still works as setup: for example staff can pick a published invoice template while Invoice Templates is not enabled.
- Every module has a configure page on the platform side, even when it has no settings yet.
- Feature modules show in the office workspace. **Members**, **Roles** and **Invoice Templates** show in the Office Admin panel.
- **Members** lets the office add people and assign existing roles. **Roles** lets the office create, edit and delete roles, and needs Members. **(default for the dependency)** This replaces the `officeAdminRoleManagement` switch.
- `custom_fields` stops being a module. Custom fields are a section on the page of the module they belong to.
- `theme` and `dashboard_config` stay modules; their client pages sit in the office configuration area.

### 6. Office Config

- `office_config` is **only a switch** that lets the client open the office configuration area. No other module depends on it, and turning it off never blocks another module's page.
- When enabled, its link is in the Office Admin sidebar, below a divider.
- The area lists only enabled modules, and only the sections the platform has marked **"Client can change this"**. Each section has its own switch, **off by default**, on the platform's configure page.
- A client change to a section needs all of: `office_config` enabled, the module enabled, the section switch on, and the person's permission.

### 7. Currency

- Currency belongs to the **Settings** module's configure page, not the office creation form. A new office starts with **BDT**.
- It can be changed at any time. A change is a **relabel, not a conversion**: every earlier amount is treated as if it was always in the new currency. The screen warns about this before saving.
- Issued invoices keep what they printed. Revising one reprints it in the current currency.
- Amounts are stored in minor units, so once an office has any amount, only a currency with the same number of decimals is accepted; otherwise every value would change by a factor of 10 or 100. **(default)**
- Reading an office's currency does not depend on the Products module.

### 8. Release

Production holds test data only. The owner wipes the database and re-creates the test tenant with the onboarding script. No backfill is written.

## Amendment (2026-12-22, PR for ADR-0012)

- Section 1: the "no office numbers" rule is for now, not permanent.
- Section 4: the tenant side may add members to offices through `tenant.office.member.assign` (owner decision, replacing the earlier default).
- `tenant.domain.read`, `add`, `verify` and `remove` become inactive: only the platform team manages domains (ADR-0012), so the Tenant Owner and the role editor never get them.
- Office invitations depend on the invitation rate limit of Qrew #118.

## What this replaces

- **ADR-0006, ADR-0007:** customer role inheritance from tenant to office, and the three removed system roles.
- **ADR-0008:** the `office_config` dependencies, `custom_fields` as a module, tenant and office self-toggle, and granting that enables automatically.
- **ADR-0010, section 2:** `invoice_templates` depends on `invoices` only, and a revision may change the printed currency.

## Consequences

- Contract changes reach a strict client, so a Qrew change and its wiring pair are merged back to back.
- A tenant owner needs one extra step to enter an office. This is intended: it makes office access visible and audited.
- The platform team can prepare an office fully before the client sees it.
