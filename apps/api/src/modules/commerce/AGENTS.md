# `modules/commerce` — Agent Guide

Office-level commerce: which modules an office has, which custom fields its records carry (both rows, never code defaults), and its products, variants, stock ledger, customers and orders.

## What

- [domain/commerce.ts](domain/commerce.ts): records and repository ports for office modules and field definitions.
- [domain/custom-fields.ts](domain/custom-fields.ts): `validateCustomFields(entity, values, definitions, { partial })`, the one validator for custom field values.
- [application/](application/): enable, disable and list modules; create, update, retire and list field definitions.
- [infrastructure/](infrastructure/): `office_modules`, `field_definitions` and `office_settings` (currency; written by [onboarding](../../cli/AGENTS.md) and office creation, never updated) schema and repositories.
- [http/routes.ts](http/routes.ts), under `/api/v1/tenants/{tenantId}/offices/{officeId}`:
  - `GET /modules` (`office.module.read`), `PUT` / `DELETE /modules/{moduleKey}` (`office.module.enable` / `disable`)
  - `GET /field-definitions?entity=` (`office.custom_field.read`, or the entity's own read key; see How), `POST /field-definitions` (`create`), `PATCH /field-definitions/{fieldId}` (`update`), `POST /field-definitions/{fieldId}/retire` (`retire`)
- [http/require-module-middleware.ts](http/require-module-middleware.ts): `createRequireModule(repo)('commerce')`, answering `403 MODULE_NOT_ENABLED`.
- [domain/products.ts](domain/products.ts), [application/products.ts](application/products.ts): products and variants. Stock, SKU and price live on the variant.
- [domain/stock.ts](domain/stock.ts), [application/stock-service.ts](application/stock-service.ts): `StockService.apply(tx, office, movement)`, the only writer of `stock_on_hand`.
- [application/stock.ts](application/stock.ts): adjust, receive, movement history and low stock.
- [http/stock-routes.ts](http/stock-routes.ts), under `.../commerce`:
  - `POST /variants/{variantId}/stock/adjust` `{ delta, note }` (`office.commerce.stock.adjust`), `POST /variants/{variantId}/stock/receive` `{ quantity, note? }` (`stock.receive`); both answer `201` with the movement
  - `GET /stock/movements?variantId&productId&reason&page&pageSize` (`stock.read_movements`), newest first
  - `GET /stock/low?page&pageSize` (`stock.read`): active variants at or below `low_stock_threshold`, furthest below first
- [application/office-settings.ts](application/office-settings.ts), [http/settings-routes.ts](http/settings-routes.ts): `GET .../commerce/settings` answers `{ currency }` (`office.commerce.product.read`, which every system and onboarding-template office role holds); `404 OFFICE_SETTINGS_NOT_FOUND` without a settings row.
- [http/product-routes.ts](http/product-routes.ts), under `.../commerce`:
  - `GET /products?page&pageSize&search&status`, `GET /products/{productId}` (`office.commerce.product.read`, which covers the variants; no route checks `variant.read`)
  - `POST /products` (`product.create` + `variant.create`), `PATCH /products/{productId}` (`product.update`), `POST /products/{productId}/archive` (`product.archive`)
  - `POST /products/{productId}/variants` (`variant.create`), `PATCH /variants/{variantId}` (`variant.update`, plus `variant.set_price` to change the price), `POST /variants/{variantId}/archive` (`variant.archive`)
- [domain/customers.ts](domain/customers.ts), [application/customers.ts](application/customers.ts): customers. `application/custom-values.ts` is the custom field write logic they share with products.
- [http/customer-routes.ts](http/customer-routes.ts), under `.../commerce` (keys are `office.crm.contact.*`):
  - `GET /customers?page&pageSize&search&status` (`read`; search matches name, phone or email), `GET /customers/{customerId}` (`read`)
  - `POST /customers` (`create`), `PATCH /customers/{customerId}` (`update`), `POST /customers/{customerId}/archive` (`archive`)
- [domain/orders.ts](domain/orders.ts), [application/orders.ts](application/orders.ts): orders, their item snapshots and status flow.
- [http/order-routes.ts](http/order-routes.ts), under `.../commerce`:
  - `GET /orders?status&customerId&from&to&search&page&pageSize`, `GET /orders/{orderId}` (`office.commerce.order.read`)
  - `POST /orders` with an `Idempotency-Key` header (`order.create`)
  - `POST /orders/{orderId}/status` `{ status }` (`order.update`), `POST /orders/{orderId}/cancel` `{ reason }` (`order.cancel`)
- Everything public is re-exported from [index.ts](index.ts) only.

## How

- **Every commerce route** authorizes with `createAuthorizeActorMiddleware` at office scope, then mounts `requireModule('commerce')`, in that order; [http/commerce-route-helpers.ts](http/commerce-route-helpers.ts) does both. The routes above configure the office, so they do not require the module.
- **Reading field definitions:** [http/require-field-read-middleware.ts](http/require-field-read-middleware.ts). `office.custom_field.read` opens every entity; otherwise `product` needs `office.commerce.product.read`, `variant` `office.commerce.variant.read` and `customer` `office.crm.contact.read`. Without `entity` the list holds only the readable entities. `403` when none is readable. Create, update and retire need `office.custom_field.*`.
- **Writing custom values:** pass the active definitions to `validateCustomFields`. Use `partial: false` on create and `partial: true` on update, store the result, and treat `null` as "remove this key". Do not validate on read.
- **Scope:** every repository method takes `{ tenantId, officeId }`, so another office's id answers `404` (`FIELD_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`, `CUSTOMER_NOT_FOUND`). Composite FKs tie every table to its office, and variants and movements to a parent in the same office.
- **Definitions:** `entity`, `key` and `type` are immutable. `select` and `multiselect` need options; other types take none. A key is unique among non-retired rows of an office and entity (`409 FIELD_KEY_TAKEN`). A retired definition cannot be edited (`409 FIELD_RETIRED`).
- **Idempotency:** enabling, disabling and retiring twice succeed and write one audit event. Every change writes `audit_logs` in the same transaction.
- **Catalog writes:** lock the product row first, then the variant, so a product always keeps an active variant (`409 LAST_ACTIVE_VARIANT`). Archived records reject changes (`409 RECORD_ARCHIVED`); archiving twice is a no-op. Archiving a product archives its variants.
- **Variants:** `options` keys equal the product's `optionNames`; both are fixed after creation. SKUs are unique per office ignoring case (`409 SKU_TAKEN`) and `options` per product (`409 VARIANT_OPTIONS_TAKEN`), among active rows. On product create the error detail names the row (`variants.{n}.sku`, `variants.{n}.options`); on variant add and update it is `sku` or `options`.
- **Stock:** never set it in a catalog write. Call `StockService.apply` inside the same `UnitOfWork`; it answers `409 INSUFFICIENT_STOCK` rather than go below 0. Initial stock is an `opening` movement. `apply` does not look at `status`: a caller that must refuse archived variants checks first. Adjust and receive do: they lock the variant row, answer `409 RECORD_ARCHIVED`, and cap stock at `MAX_STOCK` (`422`). `apply` does not enforce the cap, so a caller that adds stock must.
- **Customers:** the contract strips phone separators and keeps a leading `+`. A phone is unique among an office's active customers (`409 CUSTOMER_PHONE_TAKEN`). Archived records stay readable, reject changes and free their phone. Orders refuse an archived customer. `orderCount` and `totalSpentMinor` are on single-record responses only and leave out cancelled orders. Audit events never carry name, phone or email.
- **Creating an order:** one transaction takes the idempotency key, locks the customer, then the variants in id order, takes the office's next number, writes the order and calls `StockService.apply` per line. A repeat of the key with the same body returns the stored response; a different body is `409 IDEMPOTENCY_KEY_REUSED`. A failed create stores nothing, so the key can be retried.
- **Order rules:** the client sends variant ids, quantities, discount and delivery fee, never prices. The same variant twice is one line. Items are snapshots and never read the catalog again. Status moves `pending -> confirmed -> shipped -> delivered`; cancel only from `pending` or `confirmed`, returning stock (`409 ORDER_INVALID_TRANSITION` otherwise; `409 STOCK_LIMIT_EXCEEDED` if the return would pass `MAX_STOCK`). Currency comes from the office's `office_settings` row, else `DEFAULT_CURRENCY`. `POST /tenants/{tenantId}/offices` takes an optional `currency`; without it the office copies that of the tenant's oldest office that has one (`OfficeCurrencyPort`, declared by `modules/tenancy`).
- **Grants:** `tenant_owner` and `tenant_admin` hold all seven configuration keys and the product, variant, stock and contact (`office.crm.contact.read`, `create`, `update`, `archive`) keys, plus `office.commerce.order.read`, `create`, `update`, `cancel`. `office_manager` and `office_member` only read: `office.custom_field.read`, `office.commerce.product.read`, `office.commerce.variant.read`, `office.commerce.stock.read`, `office.commerce.stock.read_movements`, `office.crm.contact.read`, `office.commerce.order.read`. `office.module.*` keys are tenant-scoped in the catalog, so custom office roles cannot hold them.
- **Access snapshot:** this module implements `OfficeModuleLookupPort` from `authz`, which fills `entitlements[].modules`.
- **Tests:** `domain/custom-fields.test.ts`, `domain/orders.test.ts`, and `office-modules-and-fields`, `products-and-variants`, `stock-ledger`, `customers`, `orders` and `office-settings` in `apps/api/tests/integration/`, grouped into `happy paths` / `edge cases` / `error cases`.

## Why

- **No currency change:** stored prices carry no currency, so changing it would relabel them without converting.
- **Field read follows the entity:** a definition describes the form, not shop data, so staff who may read a record can read its fields.
- **Rows, not defaults:** onboarding (#17) and a later field editor write the same tables, so changing a shop needs no deploy.
- **Retire instead of delete:** stored record values stay readable, and the key can be reused in a new row.
- **New rules apply to new writes only:** making a field required or removing an option must not break reads of older records.
- **`enabled_by` and `performed_by` are membership ids without an FK:** tenant-member sessions have no `user` row, and removing a member must not disable a module or erase history.
- **Items are copies:** an order must read the same after its products change.
- **A counter row per office:** numbers have no gaps, at the cost of one office's creates taking turns.
- **The idempotency key is taken inside the order's transaction:** a concurrent retry waits for the first request, and a failed one leaves nothing behind.
- **One stock writer and an append-only ledger:** every stock number can be explained by its movements.

## Guardrails

- Update this file in the same change whenever you add or change a route, port, use case or rule here.
- A new module key needs the contracts `OfficeModuleKeySchema` and the schema enum updated together.
