# Step 05 Notes — Relational Databases and Normal Forms with Neon

**Live `/mcp` URL:** `https://learn-mcp-step-05.mohammad-tauqeer.workers.dev/mcp`

## Architecture Overview

- **Auth database (Cloudflare D1, `AUTH_DB`):** Keeps Better Auth users, sessions, companies (`organization`), memberships (`member`), and OAuth tokens.
- **Business database (Neon Postgres, `DATABASE_URL` secret):** Replaces the KV `NOTES` binding with a normalized 3NF Stockroom sales schema, connected via `node-postgres` (`pg`) in [src/db.ts](src/db.ts) with an `error` listener attached to every `Client`.
- **Read-only MCP tools (scoped to verified `org_id`):**
  - `describe_schema` — returns columns, types, comments, primary keys, unique/check constraints, and foreign keys for the 5 normalized tables (no sample rows).
  - `answer_business_question` — runs one of 10 named, fixed, parameterized queries (`monthly_revenue`, `quarterly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `average_order_value`, `repeat_customers`, `orders_by_city`, `product_sales_summary`, `low_volume_products`). Never accepts SQL from the model.
  - `compare_designs` — runs one named question against both `staging.flat_sales` and the normalized 3NF tables, reporting row differences and live anomaly diagnostics.
  - `list_company_members` — kept from Step 04 (admin-only D1 check).

## Sample Dataset (`001_staging_flat_sales.sql`)

One full year (Jan–Dec 2026) of Stockroom B2B wholesale sales:

- **36 orders** (3 per month across all 12 months)
- **8 customers**, **5 categories**, **12 products**
- **83 flat rows** in `staging.flat_sales` → **86 atomic order lines** after splitting 3 multi-product cells
- **Total revenue:** `$19,639.50`
- **Seeded company `org_id`:** `e5be432b-431e-46a8-9e8a-4a39a0f738ae` (`5` categories, `8` customers, `12` products, `36` orders, `86` order items)

### Intentional Anomalies Baked In

1. **Multi-product cells (1NF violation):** `ORD-2026-004` (`SKU-101, SKU-102`), `ORD-2026-016` (`SKU-103, SKU-104`), and `ORD-2026-029` (`SKU-108, SKU-110`, mixing categories `'Safety, Equipment'`) pack multiple values into comma-separated cells.
2. **City update anomaly (3NF violation):** `CUST-001` (`Karachi Foods`) shows `customer_city = 'Karachi'` in Jan–Jun 2026 and `'Lahore'` in Jul–Dec 2026 after moving mid-year.
3. **Price change over time (copy on purpose):** `SKU-104` (`Heavy-Duty Packing Tape (12ct)`) sold at `12.00` in H1 2026 and `14.50` in H2 2026.

## Normalization Walkthrough (1NF → 2NF → 3NF)

### Starting point: `staging.flat_sales` (`db/migrations/001_staging_flat_sales.sql`)

One row per imported spreadsheet line, storing order, customer, product, category, quantity, and price facts together in a single flat table. Because values repeat on every line, updating a customer's city misses historical rows (update anomaly), you cannot add a new product with zero sales (insert anomaly), and deleting the only order for `CUST-008` (`Multan Packaging Co`) erases the customer completely (delete anomaly).

### First Normal Form (1NF) — `db/migrations/002_1nf.sql`

- **Rule:** Every cell holds one atomic value, with no repeating groups or comma-separated lists.
- **Columns that broke 1NF:** `product_code`, `product_name`, `category_name`, `quantity`, and `unit_price` in `staging.flat_sales` stored comma-separated lists on `ORD-2026-004`, `ORD-2026-016`, and `ORD-2026-029` (forcing those columns to be `TEXT`).
- **Fix:** `staging.sales_1nf` splits those cells using `unnest(string_to_array(...)) WITH ORDINALITY` into **86 atomic rows** keyed by `(order_number, line_number)`, with `INTEGER` quantity, `NUMERIC(12,2)` unit price, and a stored generated `line_total`.

### Second Normal Form (2NF) — `db/migrations/003_2nf.sql`

- **Rule:** Already in 1NF, and in any table with a composite primary key, every non-key column must depend on the **whole** key, not just part of it.
- **Columns that broke 2NF in `staging.sales_1nf` (PK: `(order_number, line_number)`):**
  - `order_date`, `order_status`, `customer_code`, `customer_name`, `customer_email`, and `customer_city` depend only on `order_number` (part of the key).
  - `product_name` and `category_name` depend only on `product_code`, not on the order line.
- **Fix:** Split into three tables:
  - `staging.sales_2nf_products` (PK: `product_code`)
  - `staging.sales_2nf_orders` (PK: `order_number`)
  - `staging.sales_2nf_order_lines` (PK: `(order_number, line_number)`, referencing both)

### Third Normal Form (3NF) + Multi-Tenancy — `db/migrations/004_3nf.sql`

- **Rule:** Already in 2NF, and no non-key column depends on another non-key column (*every fact depends on the key, the whole key, and nothing but the key*).
- **Transitive dependencies eliminated from 2NF:**
  - `customer_name`, `customer_email`, and `customer_city` depended on `customer_code` inside `sales_2nf_orders`. Moving them into `public.customers` gives `CUST-001` exactly one row with her current city (`Lahore`).
  - `category_name` was repeated text on every product in `sales_2nf_products`. Moving it into `public.categories` gives each category one row referenced by `category_id`.
- **Deliberate copy on purpose:** `public.order_items.unit_price` stays on each order line even though `public.products.current_price` exists. When `SKU-104` rose from `12.00` to `14.50`, H1 2026 order lines kept `12.00`, preserving historical invoice accuracy.
- **Tenant-scoped keys & integrity constraints:**
  - Every table has `org_id` with composite primary key `(org_id, id)`.
  - Every foreign key includes `org_id` (`ON DELETE RESTRICT`) so no row can ever link to another company's row or leave orphan order history.
  - `NOT NULL`, `CHECK` (non-empty strings, `@` in email, `quantity > 0`, prices `>= 0`, valid order status enum), and `UNIQUE` (`(org_id, email)`, `(org_id, name)`, `(org_id, sku)`, `(org_id, order_number)`, `(org_id, order_id, line_number)`) enforce rules in Postgres itself.
  - Sample data loads into `org_id = 'demo'`, and `npm run db:seed -- <org_id>` copies it into any signed-in company.

## ER Diagram (3NF Normalized Schema)

```mermaid
erDiagram
    categories {
        text org_id PK "FK component"
        text id PK
        text name UK "NOT NULL"
        timestamptz created_at "NOT NULL"
    }

    customers {
        text org_id PK "FK component"
        text id PK
        text name "NOT NULL"
        text email UK "NOT NULL, CHECK contains @"
        text city "NOT NULL"
        timestamptz created_at "NOT NULL"
    }

    products {
        text org_id PK "FK component"
        text id PK
        text category_id FK "REFERENCES categories(org_id, id)"
        text sku UK "NOT NULL"
        text name "NOT NULL"
        numeric current_price "NOT NULL, CHECK >= 0"
        timestamptz created_at "NOT NULL"
    }

    orders {
        text org_id PK "FK component"
        text id PK
        text customer_id FK "REFERENCES customers(org_id, id)"
        text order_number UK "NOT NULL"
        date order_date "NOT NULL"
        text status "NOT NULL, CHECK enum"
        timestamptz created_at "NOT NULL"
    }

    order_items {
        text org_id PK "FK component"
        text id PK
        text order_id FK "REFERENCES orders(org_id, id)"
        text product_id FK "REFERENCES products(org_id, id)"
        integer line_number "NOT NULL, CHECK > 0"
        integer quantity "NOT NULL, CHECK > 0"
        numeric unit_price "NOT NULL, deliberate copy on purpose"
        numeric line_total "GENERATED quantity * unit_price"
        timestamptz created_at "NOT NULL"
    }

    categories ||--o{ products : "categorizes (org_id, category_id)"
    customers ||--o{ orders : "places (org_id, customer_id)"
    orders ||--|{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "sold in (org_id, product_id)"


    ```

## Migration & Seed Commands

Once `DATABASE_URL` is set in `step-05-relational-databases/.dev.vars`:

```powershell
cd step-05-relational-databases
npm run db:migrate
npm run db:seed -- e5be432b-431e-46a8-9e8a-4a39a0f738ae
```

## Verification Screenshots

- `claude.png`, `claude_2.png`, `claude-3.png` — Claude Desktop explaining the normalized schema, answering business questions, and comparing designs.
- `chatgpt.png` — ChatGPT custom MCP server explaining the 3NF schema and answering sales questions from live Neon Postgres data.

## Reflection

- **What I learned:** How to take a messy flat spreadsheet through 1NF, 2NF, and 3NF in Postgres, why composite `(org_id, id)` keys keep multi-tenant data strictly isolated, why keeping `unit_price` on `order_items` is a deliberate copy on purpose, and why fixed parameterized queries are much safer than letting the model write SQL.
- **What was hard and how I got past it:** Creating a Neon `dev` branch required removing the expiration date on `step-05` first, and `describe_schema` initially failed in production because Postgres returned `name[]` arrays from `pg_attribute.attname` as raw strings; casting `a.attname::TEXT` in `src/sales-queries.ts` fixed it and verified cleanly against live Neon.
- **What I will learn next on my own:** Production data tools on Neon with Hyperdrive, write tools, and Row-Level Security (RLS) in Step 06.