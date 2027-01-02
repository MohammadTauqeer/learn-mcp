-- 003_2nf.sql
-- Second Normal Form (2NF):
--   Rule: Already in 1NF, and in a table with a composite primary key, every non-key
--     column depends on the WHOLE key, not just part of it.
--   What broke 2NF in staging.sales_1nf (key: (order_number, line_number)):
--     - order_date, order_status, customer_code, customer_name, customer_email, and
--       customer_city depend only on order_number (part of the key).
--     - product_name and category_name depend only on product_code (not the order line).
--   Fix: Separate orders and products from order lines so each table's columns depend on
--     its full primary key. Notice two transitive dependencies still remain (customer
--     details inside sales_2nf_orders, and category_name inside sales_2nf_products) —
--     004_3nf.sql eliminates those in Third Normal Form.

CREATE TABLE staging.sales_2nf_products (
	product_code TEXT PRIMARY KEY,
	product_name TEXT NOT NULL,
	category_name TEXT NOT NULL,
	catalog_price NUMERIC(12, 2) NOT NULL CHECK (catalog_price >= 0)
);

CREATE TABLE staging.sales_2nf_orders (
	order_number TEXT PRIMARY KEY,
	order_date DATE NOT NULL,
	order_status TEXT NOT NULL CHECK (order_status IN ('pending', 'confirmed', 'fulfilled', 'cancelled')),
	customer_code TEXT NOT NULL,
	customer_name TEXT NOT NULL,
	customer_email TEXT NOT NULL,
	customer_city TEXT NOT NULL
);

CREATE TABLE staging.sales_2nf_order_lines (
	order_number TEXT NOT NULL REFERENCES staging.sales_2nf_orders (order_number),
	line_number INTEGER NOT NULL CHECK (line_number > 0),
	product_code TEXT NOT NULL REFERENCES staging.sales_2nf_products (product_code),
	quantity INTEGER NOT NULL CHECK (quantity > 0),
	-- Kept on purpose as a snapshot of the sale price at order time.
	unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
	line_total NUMERIC(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
	PRIMARY KEY (order_number, line_number)
);

-- Pick the most recent price and name observed for each SKU as the current catalog value.
INSERT INTO staging.sales_2nf_products (
	product_code,
	product_name,
	category_name,
	catalog_price
)
SELECT DISTINCT ON (product_code)
	product_code,
	product_name,
	category_name,
	unit_price AS catalog_price
FROM staging.sales_1nf
ORDER BY product_code, order_date DESC, order_number DESC, line_number DESC;

INSERT INTO staging.sales_2nf_orders (
	order_number,
	order_date,
	order_status,
	customer_code,
	customer_name,
	customer_email,
	customer_city
)
SELECT DISTINCT ON (order_number)
	order_number,
	order_date,
	order_status,
	customer_code,
	customer_name,
	customer_email,
	customer_city
FROM staging.sales_1nf
ORDER BY order_number, line_number ASC;

INSERT INTO staging.sales_2nf_order_lines (
	order_number,
	line_number,
	product_code,
	quantity,
	unit_price
)
SELECT
	order_number,
	line_number,
	product_code,
	quantity,
	unit_price
FROM staging.sales_1nf
ORDER BY order_number, line_number;
