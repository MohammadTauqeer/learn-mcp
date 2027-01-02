-- 004_3nf.sql
-- Third Normal Form (3NF) + Multi-Tenant Ownership:
--   Rule: Already in 2NF, and no non-key column depends on another non-key column
--     ("every fact depends on the key, the whole key, and nothing but the key").
--   What broke 3NF in the 2NF staging tables:
--     - sales_2nf_orders repeated customer_name, customer_email, and customer_city
--       on every order, even though those depend on customer_code, not order_number.
--       That caused the Karachi -> Lahore city update anomaly for CUST-001.
--     - sales_2nf_products stored category_name directly as repeated text on every product.
--   Deliberate copy on purpose:
--     - order_items.unit_price stays on each order line even though products.current_price
--       exists. Historical sale prices must NOT change when catalog prices increase
--       (for example, SKU-104 rose from 12.00 in H1 2026 to 14.50 in H2 2026).
--   Multi-tenant keys (book lesson 19.7):
--     - Every row is owned by org_id.
--     - Every primary key is composite: (org_id, id).
--     - Every foreign key includes org_id so no row can ever reference another org's row.

CREATE TABLE public.customers (
	org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
	id TEXT NOT NULL CHECK (length(trim(id)) > 0),
	name TEXT NOT NULL CHECK (length(trim(name)) > 0),
	email TEXT NOT NULL CHECK (position('@' IN email) > 1),
	city TEXT NOT NULL CHECK (length(trim(city)) > 0),
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, id),
	UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
	org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
	id TEXT NOT NULL CHECK (length(trim(id)) > 0),
	name TEXT NOT NULL CHECK (length(trim(name)) > 0),
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, id),
	UNIQUE (org_id, name)
);

CREATE TABLE public.products (
	org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
	id TEXT NOT NULL CHECK (length(trim(id)) > 0),
	category_id TEXT NOT NULL,
	sku TEXT NOT NULL CHECK (length(trim(sku)) > 0),
	name TEXT NOT NULL CHECK (length(trim(name)) > 0),
	current_price NUMERIC(12, 2) NOT NULL CHECK (current_price >= 0),
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, id),
	UNIQUE (org_id, sku),
	FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.orders (
	org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
	id TEXT NOT NULL CHECK (length(trim(id)) > 0),
	customer_id TEXT NOT NULL,
	order_number TEXT NOT NULL CHECK (length(trim(order_number)) > 0),
	order_date DATE NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'fulfilled', 'cancelled')),
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, id),
	UNIQUE (org_id, order_number),
	FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.order_items (
	org_id TEXT NOT NULL CHECK (length(trim(org_id)) > 0),
	id TEXT NOT NULL CHECK (length(trim(id)) > 0),
	order_id TEXT NOT NULL,
	product_id TEXT NOT NULL,
	line_number INTEGER NOT NULL CHECK (line_number > 0),
	quantity INTEGER NOT NULL CHECK (quantity > 0),
	-- Deliberate copy on purpose: captures price at sale time so catalog price changes never rewrite past invoices.
	unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
	line_total NUMERIC(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
	created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, id),
	UNIQUE (org_id, order_id, line_number),
	FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, id) ON DELETE RESTRICT,
	FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, id) ON DELETE RESTRICT
);

-- Indexes matching the tenant-scoped read queries.
CREATE INDEX idx_orders_org_date ON public.orders (org_id, order_date);
CREATE INDEX idx_orders_org_customer ON public.orders (org_id, customer_id);
CREATE INDEX idx_products_org_category ON public.products (org_id, category_id);
CREATE INDEX idx_order_items_org_order ON public.order_items (org_id, order_id);
CREATE INDEX idx_order_items_org_product ON public.order_items (org_id, product_id);

-- Table and column comments surfaced by describe_schema.
COMMENT ON TABLE public.customers IS 'One row per customer per company. Stores current customer city once to prevent update anomalies.';
COMMENT ON TABLE public.categories IS 'Product categories owned by a company.';
COMMENT ON TABLE public.products IS 'Catalog products owned by a company, linked to categories and holding current_price.';
COMMENT ON TABLE public.orders IS 'Order headers owned by a company, linked to customers.';
COMMENT ON TABLE public.order_items IS 'Atomic order line items owned by a company, linked to orders and products.';
COMMENT ON COLUMN public.order_items.unit_price IS 'Deliberate copy on purpose: price at the time of sale so future catalog price updates do not alter historical totals.';

-- Load normalized 2026 sample data into the demo org ('demo').
INSERT INTO public.categories (org_id, id, name)
SELECT
	'demo',
	'CAT-' || lpad(row_number() OVER (ORDER BY category_name)::TEXT, 3, '0'),
	category_name
FROM (
	SELECT DISTINCT category_name
	FROM staging.sales_2nf_products
) AS distinct_categories
ORDER BY category_name;

-- Pick each customer's most recent city/name/email from order history (resolves CUST-001's move to Lahore).
INSERT INTO public.customers (org_id, id, name, email, city)
SELECT DISTINCT ON (customer_code)
	'demo',
	customer_code,
	customer_name,
	lower(customer_email),
	customer_city
FROM staging.sales_2nf_orders
ORDER BY customer_code, order_date DESC, order_number DESC;

INSERT INTO public.products (org_id, id, category_id, sku, name, current_price)
SELECT
	'demo',
	p.product_code,
	c.id,
	p.product_code,
	p.product_name,
	p.catalog_price
FROM staging.sales_2nf_products AS p
INNER JOIN public.categories AS c
	ON c.org_id = 'demo' AND c.name = p.category_name
ORDER BY p.product_code;

INSERT INTO public.orders (org_id, id, customer_id, order_number, order_date, status)
SELECT
	'demo',
	order_number,
	customer_code,
	order_number,
	order_date,
	order_status
FROM staging.sales_2nf_orders
ORDER BY order_date, order_number;

INSERT INTO public.order_items (
	org_id,
	id,
	order_id,
	product_id,
	line_number,
	quantity,
	unit_price
)
SELECT
	'demo',
	ol.order_number || '-' || lpad(ol.line_number::TEXT, 2, '0'),
	ol.order_number,
	ol.product_code,
	ol.line_number,
	ol.quantity,
	ol.unit_price
FROM staging.sales_2nf_order_lines AS ol
ORDER BY ol.order_number, ol.line_number;
