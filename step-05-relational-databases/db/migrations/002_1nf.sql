-- 002_1nf.sql
-- First Normal Form (1NF):
--   Rule: Every cell holds one atomic value, and there are no repeating groups.
--   What broke 1NF in staging.flat_sales:
--     Three rows store comma-separated lists inside product_code, product_name,
--     category_name, quantity, and unit_price (for example 'SKU-108, SKU-110' and
--     'Safety, Equipment').
--   Fix: Split multi-product cells into one atomic row per (order_number, line_number)
--     with typed NUMERIC/INTEGER columns.

CREATE TABLE staging.sales_1nf (
	order_number TEXT NOT NULL,
	line_number INTEGER NOT NULL CHECK (line_number > 0),
	order_date DATE NOT NULL,
	order_status TEXT NOT NULL CHECK (order_status IN ('pending', 'confirmed', 'fulfilled', 'cancelled')),
	customer_code TEXT NOT NULL,
	customer_name TEXT NOT NULL,
	customer_email TEXT NOT NULL,
	customer_city TEXT NOT NULL,
	product_code TEXT NOT NULL,
	product_name TEXT NOT NULL,
	category_name TEXT NOT NULL,
	quantity INTEGER NOT NULL CHECK (quantity > 0),
	unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
	line_total NUMERIC(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
	source_flat_row_id INTEGER NOT NULL REFERENCES staging.flat_sales (row_id),
	PRIMARY KEY (order_number, line_number)
);

WITH expanded AS (
	SELECT
		fs.row_id,
		fs.order_number,
		fs.order_date,
		fs.order_status,
		fs.customer_code,
		fs.customer_name,
		fs.customer_email,
		fs.customer_city,
		trim(parts.product_code) AS product_code,
		trim(parts.product_name) AS product_name,
		trim(parts.category_name) AS category_name,
		trim(parts.quantity_text)::INTEGER AS quantity,
		trim(parts.unit_price_text)::NUMERIC(12, 2) AS unit_price,
		parts.item_ordinality
	FROM staging.flat_sales AS fs
	CROSS JOIN LATERAL unnest(
		string_to_array(fs.product_code, ','),
		string_to_array(fs.product_name, ','),
		string_to_array(fs.category_name, ','),
		string_to_array(fs.quantity, ','),
		string_to_array(fs.unit_price, ',')
	) WITH ORDINALITY AS parts(
		product_code,
		product_name,
		category_name,
		quantity_text,
		unit_price_text,
		item_ordinality
	)
)
INSERT INTO staging.sales_1nf (
	order_number,
	line_number,
	order_date,
	order_status,
	customer_code,
	customer_name,
	customer_email,
	customer_city,
	product_code,
	product_name,
	category_name,
	quantity,
	unit_price,
	source_flat_row_id
)
SELECT
	order_number,
	row_number() OVER (
		PARTITION BY order_number
		ORDER BY row_id, item_ordinality
	)::INTEGER AS line_number,
	order_date,
	order_status,
	customer_code,
	customer_name,
	customer_email,
	customer_city,
	product_code,
	product_name,
	category_name,
	quantity,
	unit_price,
	row_id
FROM expanded
ORDER BY order_number, line_number;
