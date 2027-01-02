import type { Client } from "pg";
import { z } from "zod";

export const BUSINESS_QUESTIONS = [
	"monthly_revenue",
	"quarterly_revenue",
	"top_products",
	"best_customers",
	"revenue_by_category",
	"average_order_value",
	"repeat_customers",
	"orders_by_city",
	"product_sales_summary",
	"low_volume_products",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const businessQuestionSchema = z.enum(BUSINESS_QUESTIONS);

export type QueryRow = Record<string, string | number | boolean | null>;

interface QuestionDefinition {
	title: string;
	description: string;
	labelColumn: string;
	numericColumns: ReadonlyArray<string>;
	normalizedSql: string;
	flatSql: string;
	anomalyHint: string;
}

export const QUESTION_DEFINITIONS: Record<BusinessQuestion, QuestionDefinition> = {
	monthly_revenue: {
		title: "Monthly Revenue",
		description: "Total revenue, order count, and units sold grouped by calendar month.",
		labelColumn: "month",
		numericColumns: ["order_count", "units_sold", "revenue"],
		normalizedSql: `
			SELECT
				to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
				count(DISTINCT o.id)::INTEGER AS order_count,
				sum(oi.quantity)::INTEGER AS units_sold,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.orders AS o
			INNER JOIN public.order_items AS oi
				ON oi.org_id = o.org_id AND oi.order_id = o.id
			WHERE o.org_id = $1
			GROUP BY 1
			ORDER BY 1 ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				to_char(date_trunc('month', fs.order_date), 'YYYY-MM') AS month,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				-- Naive flat query cannot parse comma-separated quantity cells like '3, 2', so it drops them.
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY 1
			ORDER BY 1 ASC
			LIMIT $2
		`,
		anomalyHint:
			"Multi-product cells hold comma-separated quantities (for example '3, 2'), so a naive flat query undercounts units_sold even when line_total matches.",
	},
	quarterly_revenue: {
		title: "Quarterly Revenue",
		description: "Total revenue, order count, and units sold grouped by calendar quarter.",
		labelColumn: "quarter",
		numericColumns: ["order_count", "units_sold", "revenue"],
		normalizedSql: `
			SELECT
				to_char(date_trunc('quarter', o.order_date), 'YYYY-"Q"Q') AS quarter,
				count(DISTINCT o.id)::INTEGER AS order_count,
				sum(oi.quantity)::INTEGER AS units_sold,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.orders AS o
			INNER JOIN public.order_items AS oi
				ON oi.org_id = o.org_id AND oi.order_id = o.id
			WHERE o.org_id = $1
			GROUP BY 1
			ORDER BY 1 ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				to_char(date_trunc('quarter', fs.order_date), 'YYYY-"Q"Q') AS quarter,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY 1
			ORDER BY 1 ASC
			LIMIT $2
		`,
		anomalyHint:
			"Non-atomic quantity cells prevent simple SUM(quantity::int) on staging.flat_sales, causing undercounted units in Q1, Q2, and Q4.",
	},
	top_products: {
		title: "Top Products",
		description: "Products ranked by total revenue (highest first).",
		labelColumn: "product_name",
		numericColumns: ["units_sold", "order_count", "revenue"],
		normalizedSql: `
			SELECT
				p.sku AS sku,
				p.name AS product_name,
				cat.name AS category_name,
				sum(oi.quantity)::INTEGER AS units_sold,
				count(DISTINCT oi.order_id)::INTEGER AS order_count,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.order_items AS oi
			INNER JOIN public.products AS p
				ON p.org_id = oi.org_id AND p.id = oi.product_id
			INNER JOIN public.categories AS cat
				ON cat.org_id = p.org_id AND cat.id = p.category_id
			WHERE oi.org_id = $1
			GROUP BY p.sku, p.name, cat.name
			ORDER BY revenue DESC, p.sku ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.product_code AS sku,
				fs.product_name AS product_name,
				fs.category_name AS category_name,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY fs.product_code, fs.product_name, fs.category_name
			ORDER BY revenue DESC, fs.product_code ASC
			LIMIT $2
		`,
		anomalyHint:
			"1NF violation: multi-product cells appear as phantom combined products (for example 'SKU-101, SKU-102') and undercount the real individual SKUs.",
	},
	best_customers: {
		title: "Best Customers",
		description: "Customers ranked by total spend (highest first).",
		labelColumn: "customer_name",
		numericColumns: ["order_count", "units_sold", "total_spend"],
		normalizedSql: `
			SELECT
				c.id AS customer_id,
				c.name AS customer_name,
				c.city AS current_city,
				count(DISTINCT o.id)::INTEGER AS order_count,
				sum(oi.quantity)::INTEGER AS units_sold,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS total_spend
			FROM public.customers AS c
			INNER JOIN public.orders AS o
				ON o.org_id = c.org_id AND o.customer_id = c.id
			INNER JOIN public.order_items AS oi
				ON oi.org_id = o.org_id AND oi.order_id = o.id
			WHERE c.org_id = $1
			GROUP BY c.id, c.name, c.city
			ORDER BY total_spend DESC, c.id ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.customer_code AS customer_id,
				fs.customer_name AS customer_name,
				string_agg(DISTINCT fs.customer_city, ' / ' ORDER BY fs.customer_city) AS current_city,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS total_spend
			FROM staging.flat_sales AS fs
			GROUP BY fs.customer_code, fs.customer_name
			ORDER BY total_spend DESC, fs.customer_code ASC
			LIMIT $2
		`,
		anomalyHint:
			"In staging.flat_sales, CUST-001 (Karachi Foods) shows two conflicting cities ('Karachi / Lahore') because customer_city is repeated on every line.",
	},
	revenue_by_category: {
		title: "Revenue by Category",
		description: "Total revenue, distinct orders, and units sold grouped by product category.",
		labelColumn: "category_name",
		numericColumns: ["order_count", "units_sold", "revenue"],
		normalizedSql: `
			SELECT
				cat.name AS category_name,
				count(DISTINCT oi.order_id)::INTEGER AS order_count,
				sum(oi.quantity)::INTEGER AS units_sold,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.order_items AS oi
			INNER JOIN public.products AS p
				ON p.org_id = oi.org_id AND p.id = oi.product_id
			INNER JOIN public.categories AS cat
				ON cat.org_id = p.org_id AND cat.id = p.category_id
			WHERE oi.org_id = $1
			GROUP BY cat.name
			ORDER BY revenue DESC, cat.name ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.category_name AS category_name,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY fs.category_name
			ORDER BY revenue DESC, fs.category_name ASC
			LIMIT $2
		`,
		anomalyHint:
			"1NF violation creates bogus combined categories like 'POS Supplies, POS Supplies', 'Packaging, Packaging', and 'Safety, Equipment'.",
	},
	average_order_value: {
		title: "Average Order Value",
		description: "Overall order count, total revenue, average order value, and min/max order totals.",
		labelColumn: "metric_scope",
		numericColumns: ["order_count", "total_revenue", "avg_order_value", "min_order_value", "max_order_value"],
		normalizedSql: `
			WITH order_totals AS (
				SELECT
					o.id,
					sum(oi.line_total) AS order_total
				FROM public.orders AS o
				INNER JOIN public.order_items AS oi
					ON oi.org_id = o.org_id AND oi.order_id = o.id
				WHERE o.org_id = $1
				GROUP BY o.id
			)
			SELECT
				'all_orders'::TEXT AS metric_scope,
				count(*)::INTEGER AS order_count,
				round(coalesce(sum(order_total), 0), 2)::DOUBLE PRECISION AS total_revenue,
				round(coalesce(avg(order_total), 0), 2)::DOUBLE PRECISION AS avg_order_value,
				round(coalesce(min(order_total), 0), 2)::DOUBLE PRECISION AS min_order_value,
				round(coalesce(max(order_total), 0), 2)::DOUBLE PRECISION AS max_order_value
			FROM order_totals
			LIMIT $2
		`,
		flatSql: `
			WITH order_totals AS (
				SELECT
					fs.order_number,
					sum(fs.line_total) AS order_total
				FROM staging.flat_sales AS fs
				GROUP BY fs.order_number
			)
			SELECT
				'all_orders'::TEXT AS metric_scope,
				count(*)::INTEGER AS order_count,
				round(coalesce(sum(order_total), 0), 2)::DOUBLE PRECISION AS total_revenue,
				round(coalesce(avg(order_total), 0), 2)::DOUBLE PRECISION AS avg_order_value,
				round(coalesce(min(order_total), 0), 2)::DOUBLE PRECISION AS min_order_value,
				round(coalesce(max(order_total), 0), 2)::DOUBLE PRECISION AS max_order_value
			FROM order_totals
			LIMIT $2
		`,
		anomalyHint:
			"Order totals match here because staging.flat_sales precomputed line_total accurately — proving normalization preserved every dollar of revenue.",
	},
	repeat_customers: {
		title: "Repeat Customers",
		description: "Customers who placed 2 or more orders, sorted by order count and total spend.",
		labelColumn: "customer_name",
		numericColumns: ["order_count", "total_spend"],
		normalizedSql: `
			SELECT
				c.id AS customer_id,
				c.name AS customer_name,
				c.city AS current_city,
				count(DISTINCT o.id)::INTEGER AS order_count,
				min(o.order_date)::TEXT AS first_order_date,
				max(o.order_date)::TEXT AS last_order_date,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS total_spend
			FROM public.customers AS c
			INNER JOIN public.orders AS o
				ON o.org_id = c.org_id AND o.customer_id = c.id
			INNER JOIN public.order_items AS oi
				ON oi.org_id = o.org_id AND oi.order_id = o.id
			WHERE c.org_id = $1
			GROUP BY c.id, c.name, c.city
			HAVING count(DISTINCT o.id) >= 2
			ORDER BY order_count DESC, total_spend DESC, c.id ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.customer_code AS customer_id,
				fs.customer_name AS customer_name,
				string_agg(DISTINCT fs.customer_city, ' / ' ORDER BY fs.customer_city) AS current_city,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				min(fs.order_date)::TEXT AS first_order_date,
				max(fs.order_date)::TEXT AS last_order_date,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS total_spend
			FROM staging.flat_sales AS fs
			GROUP BY fs.customer_code, fs.customer_name
			HAVING count(DISTINCT fs.order_number) >= 2
			ORDER BY order_count DESC, total_spend DESC, fs.customer_code ASC
			LIMIT $2
		`,
		anomalyHint:
			"Customer identity works here only by grouping on customer_code; grouping by (customer_name, customer_city) in the flat table would split CUST-001 into two different 'customers'.",
	},
	orders_by_city: {
		title: "Orders by City",
		description: "Order count, customer count, and revenue grouped by customer city.",
		labelColumn: "city",
		numericColumns: ["customer_count", "order_count", "revenue"],
		normalizedSql: `
			SELECT
				c.city AS city,
				count(DISTINCT c.id)::INTEGER AS customer_count,
				count(DISTINCT o.id)::INTEGER AS order_count,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.customers AS c
			INNER JOIN public.orders AS o
				ON o.org_id = c.org_id AND o.customer_id = c.id
			INNER JOIN public.order_items AS oi
				ON oi.org_id = o.org_id AND oi.order_id = o.id
			WHERE c.org_id = $1
			GROUP BY c.city
			ORDER BY revenue DESC, c.city ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.customer_city AS city,
				count(DISTINCT fs.customer_code)::INTEGER AS customer_count,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY fs.customer_city
			ORDER BY revenue DESC, fs.customer_city ASC
			LIMIT $2
		`,
		anomalyHint:
			"3NF city update anomaly: staging.flat_sales counts CUST-001 (Karachi Foods) in BOTH Karachi (Jan-Jun) and Lahore (Jul-Dec), inflating distinct customer counts across cities and shifting revenue between cities.",
	},
	product_sales_summary: {
		title: "Product Sales Summary",
		description:
			"Every product with units sold, revenue, average realized unit price, and current catalog price.",
		labelColumn: "product_name",
		numericColumns: ["units_sold", "order_count", "avg_sale_price", "current_price", "revenue"],
		normalizedSql: `
			SELECT
				p.sku AS sku,
				p.name AS product_name,
				cat.name AS category_name,
				sum(oi.quantity)::INTEGER AS units_sold,
				count(DISTINCT oi.order_id)::INTEGER AS order_count,
				round(sum(oi.line_total) / sum(oi.quantity), 2)::DOUBLE PRECISION AS avg_sale_price,
				round(p.current_price, 2)::DOUBLE PRECISION AS current_price,
				round(sum(oi.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM public.products AS p
			INNER JOIN public.categories AS cat
				ON cat.org_id = p.org_id AND cat.id = p.category_id
			LEFT JOIN public.order_items AS oi
				ON oi.org_id = p.org_id AND oi.product_id = p.id
			WHERE p.org_id = $1
			GROUP BY p.sku, p.name, cat.name, p.current_price
			ORDER BY p.sku ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.product_code AS sku,
				fs.product_name AS product_name,
				fs.category_name AS category_name,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				round(avg(CASE WHEN fs.unit_price ~ '^\\d+(\\.\\d+)?$' THEN fs.unit_price::NUMERIC END), 2)::DOUBLE PRECISION AS avg_sale_price,
				round(max(CASE WHEN fs.unit_price ~ '^\\d+(\\.\\d+)?$' THEN fs.unit_price::NUMERIC END), 2)::DOUBLE PRECISION AS current_price,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY fs.product_code, fs.product_name, fs.category_name
			ORDER BY fs.product_code ASC
			LIMIT $2
		`,
		anomalyHint:
			"Combines both lessons: multi-product cells break SKU grouping in staging.flat_sales, while SKU-104 shows avg_sale_price < current_price in normalized tables because unit_price is preserved at sale time.",
	},
	low_volume_products: {
		title: "Low-Volume Products",
		description: "Products ranked from fewest units sold upward to spot slow-moving inventory.",
		labelColumn: "product_name",
		numericColumns: ["units_sold", "order_count", "revenue"],
		normalizedSql: `
			SELECT
				p.sku AS sku,
				p.name AS product_name,
				cat.name AS category_name,
				coalesce(sum(oi.quantity), 0)::INTEGER AS units_sold,
				count(DISTINCT oi.order_id)::INTEGER AS order_count,
				round(coalesce(sum(oi.line_total), 0), 2)::DOUBLE PRECISION AS revenue
			FROM public.products AS p
			INNER JOIN public.categories AS cat
				ON cat.org_id = p.org_id AND cat.id = p.category_id
			LEFT JOIN public.order_items AS oi
				ON oi.org_id = p.org_id AND oi.product_id = p.id
			WHERE p.org_id = $1
			GROUP BY p.sku, p.name, cat.name
			ORDER BY units_sold ASC, revenue ASC, p.sku ASC
			LIMIT $2
		`,
		flatSql: `
			SELECT
				fs.product_code AS sku,
				fs.product_name AS product_name,
				fs.category_name AS category_name,
				sum(CASE WHEN fs.quantity ~ '^\\d+$' THEN fs.quantity::INTEGER ELSE 0 END)::INTEGER AS units_sold,
				count(DISTINCT fs.order_number)::INTEGER AS order_count,
				round(sum(fs.line_total), 2)::DOUBLE PRECISION AS revenue
			FROM staging.flat_sales AS fs
			GROUP BY fs.product_code, fs.product_name, fs.category_name
			ORDER BY units_sold ASC, revenue ASC, fs.product_code ASC
			LIMIT $2
		`,
		anomalyHint:
			"In staging.flat_sales, multi-product cells appear at the top with 0 parsed units sold, hiding genuine slow-moving items like SKU-112 (Industrial Floor Scale).",
	},
};

function normalizeRow(row: Record<string, unknown>): QueryRow {
	const result: QueryRow = {};
	for (const [key, value] of Object.entries(row)) {
		if (
			value === null ||
			typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
		) {
			result[key] = value;
		} else {
			result[key] = String(value);
		}
	}
	return result;
}

export interface SchemaColumn {
	name: string;
	dataType: string;
	nullable: boolean;
	defaultValue: string | null;
	comment: string | null;
}

export interface SchemaForeignKey {
	constraintName: string;
	columns: Array<string>;
	referencedTable: string;
	referencedColumns: Array<string>;
	onDelete: string;
}

export interface SchemaTable {
	schema: string;
	name: string;
	description: string | null;
	columns: Array<SchemaColumn>;
	primaryKey: Array<string>;
	uniqueConstraints: Array<{ name: string; columns: Array<string> }>;
	checkConstraints: Array<{ name: string; definition: string }>;
	foreignKeys: Array<SchemaForeignKey>;
}

const NORMALIZED_TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export async function describeSalesSchema(client: Client): Promise<{
	tables: Array<SchemaTable>;
	tenantDesignNote: string;
}> {
	const colRes = await client.query<{
		table_name: string;
		column_name: string;
		data_type: string;
		is_nullable: string;
		column_default: string | null;
		table_comment: string | null;
		column_comment: string | null;
	}>(
		`SELECT
			c.table_name,
			c.column_name,
			format_type(a.atttypid, a.atttypmod) AS data_type,
			c.is_nullable,
			c.column_default,
			obj_description(cls.oid, 'pg_class') AS table_comment,
			col_description(cls.oid, a.attnum) AS column_comment
		FROM information_schema.columns AS c
		INNER JOIN pg_class AS cls
			ON cls.relname = c.table_name
		INNER JOIN pg_namespace AS ns
			ON ns.oid = cls.relnamespace AND ns.nspname = c.table_schema
		INNER JOIN pg_attribute AS a
			ON a.attrelid = cls.oid AND a.attname = c.column_name
		WHERE c.table_schema = 'public'
			AND c.table_name = ANY($1::TEXT[])
		ORDER BY c.table_name, c.ordinal_position`,
		[NORMALIZED_TABLES],
	);

	const conRes = await client.query<{
		table_name: string;
		constraint_name: string;
		constraint_type: string;
		definition: string;
		columns: Array<string>;
		referenced_table: string | null;
		referenced_columns: Array<string> | null;
		on_delete: string | null;
	}>(
		`SELECT
			cls.relname AS table_name,
			con.conname AS constraint_name,
			con.contype::TEXT AS constraint_type,
			pg_get_constraintdef(con.oid) AS definition,
			ARRAY(
				SELECT a.attname::TEXT
				FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
				INNER JOIN pg_attribute AS a
					ON a.attrelid = con.conrelid AND a.attnum = k.attnum
				ORDER BY k.ord
			) AS columns,
			ref_cls.relname AS referenced_table,
			CASE
				WHEN con.confrelid = 0 THEN NULL
				ELSE ARRAY(
					SELECT a.attname::TEXT
					FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
					INNER JOIN pg_attribute AS a
						ON a.attrelid = con.confrelid AND a.attnum = k.attnum
					ORDER BY k.ord
				)
			END AS referenced_columns,
			CASE con.confdeltype
				WHEN 'a' THEN 'NO ACTION'
				WHEN 'r' THEN 'RESTRICT'
				WHEN 'c' THEN 'CASCADE'
				WHEN 'n' THEN 'SET NULL'
				WHEN 'd' THEN 'SET DEFAULT'
				ELSE NULL
			END AS on_delete
		FROM pg_constraint AS con
		INNER JOIN pg_class AS cls
			ON cls.oid = con.conrelid
		INNER JOIN pg_namespace AS ns
			ON ns.oid = cls.relnamespace
		LEFT JOIN pg_class AS ref_cls
			ON ref_cls.oid = con.confrelid
		WHERE ns.nspname = 'public'
			AND cls.relname = ANY($1::TEXT[])
			AND con.contype IN ('p', 'u', 'f', 'c')
		ORDER BY cls.relname, con.contype, con.conname`,
		[NORMALIZED_TABLES],
	);

	const tableMap = new Map<string, SchemaTable>();
	for (const tableName of NORMALIZED_TABLES) {
		tableMap.set(tableName, {
			schema: "public",
			name: tableName,
			description: null,
			columns: [],
			primaryKey: [],
			uniqueConstraints: [],
			checkConstraints: [],
			foreignKeys: [],
		});
	}

	for (const row of colRes.rows) {
		const table = tableMap.get(row.table_name);
		if (!table) {
			continue;
		}
		if (row.table_comment && !table.description) {
			table.description = row.table_comment;
		}
		table.columns.push({
			name: row.column_name,
			dataType: row.data_type,
			nullable: row.is_nullable === "YES",
			defaultValue: row.column_default,
			comment: row.column_comment,
		});
	}

	for (const row of conRes.rows) {
		const table = tableMap.get(row.table_name);
		if (!table) {
			continue;
		}
		if (row.constraint_type === "p") {
			table.primaryKey = row.columns;
		} else if (row.constraint_type === "u") {
			table.uniqueConstraints.push({
				name: row.constraint_name,
				columns: row.columns,
			});
		} else if (row.constraint_type === "c") {
			table.checkConstraints.push({
				name: row.constraint_name,
				definition: row.definition,
			});
		} else if (row.constraint_type === "f" && row.referenced_table) {
			table.foreignKeys.push({
				constraintName: row.constraint_name,
				columns: row.columns,
				referencedTable: row.referenced_table,
				referencedColumns: row.referenced_columns ?? [],
				onDelete: row.on_delete ?? "RESTRICT",
			});
		}
	}

	return {
		tables: NORMALIZED_TABLES.map((name) => tableMap.get(name)!),
		tenantDesignNote:
			"All 5 normalized tables are in 3NF (with order_items.unit_price kept deliberately as a copy of the sale price), owned by org_id, with composite primary keys (org_id, id) and foreign keys that include org_id so rows can never link across companies.",
	};
}

export async function runBusinessQuestion(
	client: Client,
	orgId: string,
	question: BusinessQuestion,
	limit: number,
): Promise<{
	question: BusinessQuestion;
	title: string;
	description: string;
	rows: Array<QueryRow>;
	rowCount: number;
}> {
	const def = QUESTION_DEFINITIONS[question];
	const result = await client.query<Record<string, unknown>>(def.normalizedSql, [orgId, limit]);
	const rows = result.rows.map(normalizeRow);
	return {
		question,
		title: def.title,
		description: def.description,
		rows,
		rowCount: rows.length,
	};
}

export interface DesignValueDifference {
	key: string;
	column: string;
	flatValue: string | number | boolean | null;
	normalizedValue: string | number | boolean | null;
}

export interface DetectedAnomalies {
	multiProductFlatRows: Array<{ orderNumber: string; productCode: string; categoryName: string }>;
	conflictingCustomerCities: Array<{ customerCode: string; customerName: string; cities: Array<string> }>;
	productsWithPriceChanges: Array<{ sku: string; name: string; salePrices: Array<string>; currentPrice: string }>;
}

export async function compareDesigns(
	client: Client,
	orgId: string,
	question: BusinessQuestion,
	limit: number,
): Promise<{
	question: BusinessQuestion;
	title: string;
	anomalyHint: string;
	orgHasSeededData: boolean;
	normalizedRows: Array<QueryRow>;
	flatRows: Array<QueryRow>;
	rowsMatch: boolean;
	onlyInFlat: Array<string>;
	onlyInNormalized: Array<string>;
	valueDifferences: Array<DesignValueDifference>;
	anomalies: DetectedAnomalies;
}> {
	const def = QUESTION_DEFINITIONS[question];

	const [normRes, flatRes, multiRes, cityRes, priceRes] = await Promise.all([
		client.query<Record<string, unknown>>(def.normalizedSql, [orgId, limit]),
		client.query<Record<string, unknown>>(def.flatSql, [limit]),
		client.query<{ order_number: string; product_code: string; category_name: string }>(
			`SELECT order_number, product_code, category_name
			 FROM staging.flat_sales
			 WHERE product_code LIKE '%,%'
			 ORDER BY order_date ASC, order_number ASC`,
		),
		client.query<{ customer_code: string; customer_name: string; cities: Array<string> }>(
			`SELECT
				customer_code,
				min(customer_name) AS customer_name,
				array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
			 FROM staging.flat_sales
			 GROUP BY customer_code
			 HAVING count(DISTINCT customer_city) > 1
			 ORDER BY customer_code ASC`,
		),
		client.query<{ sku: string; name: string; sale_prices: Array<string>; current_price: string }>(
			`SELECT
				p.sku,
				p.name,
				array_agg(DISTINCT oi.unit_price::TEXT ORDER BY oi.unit_price::TEXT) AS sale_prices,
				p.current_price::TEXT AS current_price
			 FROM public.products AS p
			 INNER JOIN public.order_items AS oi
				ON oi.org_id = p.org_id AND oi.product_id = p.id
			 WHERE p.org_id = $1
			 GROUP BY p.sku, p.name, p.current_price
			 HAVING count(DISTINCT oi.unit_price) > 1
			 ORDER BY p.sku ASC`,
			[orgId],
		),
	]);

	const normalizedRows = normRes.rows.map(normalizeRow);
	const flatRows = flatRes.rows.map(normalizeRow);

	const normByKey = new Map<string, QueryRow>();
	for (const row of normalizedRows) {
		normByKey.set(String(row[def.labelColumn] ?? ""), row);
	}
	const flatByKey = new Map<string, QueryRow>();
	for (const row of flatRows) {
		flatByKey.set(String(row[def.labelColumn] ?? ""), row);
	}

	const onlyInFlat = [...flatByKey.keys()].filter((key) => !normByKey.has(key));
	const onlyInNormalized = [...normByKey.keys()].filter((key) => !flatByKey.has(key));
	const valueDifferences: Array<DesignValueDifference> = [];

	for (const [key, normRow] of normByKey.entries()) {
		const flatRow = flatByKey.get(key);
		if (!flatRow) {
			continue;
		}
		for (const col of def.numericColumns) {
			const normVal = normRow[col] ?? null;
			const flatVal = flatRow[col] ?? null;
			if (normVal !== flatVal) {
				valueDifferences.push({
					key,
					column: col,
					flatValue: flatVal,
					normalizedValue: normVal,
				});
			}
		}
	}

	const orgHasSeededData = normalizedRows.length > 0;
	const rowsMatch =
		orgHasSeededData &&
		onlyInFlat.length === 0 &&
		onlyInNormalized.length === 0 &&
		valueDifferences.length === 0;

	return {
		question,
		title: def.title,
		anomalyHint: def.anomalyHint,
		orgHasSeededData,
		normalizedRows,
		flatRows,
		rowsMatch,
		onlyInFlat,
		onlyInNormalized,
		valueDifferences,
		anomalies: {
			multiProductFlatRows: multiRes.rows.map((r) => ({
				orderNumber: r.order_number,
				productCode: r.product_code,
				categoryName: r.category_name,
			})),
			conflictingCustomerCities: cityRes.rows.map((r) => ({
				customerCode: r.customer_code,
				customerName: r.customer_name,
				cities: r.cities,
			})),
			productsWithPriceChanges: priceRes.rows.map((r) => ({
				sku: r.sku,
				name: r.name,
				salePrices: r.sale_prices,
				currentPrice: r.current_price,
			})),
		},
	};
}
