import { connectScriptClient } from "./db-env.ts";

const SOURCE_ORG_ID = "demo";

function parseTargetOrgId(): string {
	const args = process.argv.slice(2);
	let orgId: string | undefined;

	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === "--org" && args[i + 1]) {
			orgId = args[i + 1];
			break;
		}
		if (arg.startsWith("--org=")) {
			orgId = arg.slice("--org=".length);
			break;
		}
		if (!arg.startsWith("-")) {
			orgId = arg;
			break;
		}
	}

	const resolved = (orgId ?? process.env.ORG_ID ?? "").trim();
	if (!resolved) {
		throw new Error(
			"Provide a target org_id: npm run db:seed -- <org_id> (or --org <org_id> / ORG_ID=<org_id>).",
		);
	}
	if (resolved === SOURCE_ORG_ID) {
		throw new Error(
			`Target org_id cannot be "${SOURCE_ORG_ID}" (that is the source demo company created by 004_3nf.sql).`,
		);
	}
	return resolved;
}

async function main(): Promise<void> {
	const targetOrgId = parseTargetOrgId();
	const client = await connectScriptClient();

	try {
		await client.query("BEGIN");
		try {
			const demoCheck = await client.query<{ count: string }>(
				"SELECT count(*)::TEXT AS count FROM public.orders WHERE org_id = $1",
				[SOURCE_ORG_ID],
			);
			const demoOrderCount = Number(demoCheck.rows[0]?.count ?? "0");
			if (demoOrderCount === 0) {
				throw new Error(
					`Source org "${SOURCE_ORG_ID}" has no orders. Run "npm run db:migrate" first.`,
				);
			}

			const catRes = await client.query(
				`INSERT INTO public.categories (org_id, id, name)
				 SELECT $1, id, name
				 FROM public.categories
				 WHERE org_id = $2
				 ON CONFLICT (org_id, id) DO NOTHING`,
				[targetOrgId, SOURCE_ORG_ID],
			);

			const custRes = await client.query(
				`INSERT INTO public.customers (org_id, id, name, email, city)
				 SELECT $1, id, name, email, city
				 FROM public.customers
				 WHERE org_id = $2
				 ON CONFLICT (org_id, id) DO NOTHING`,
				[targetOrgId, SOURCE_ORG_ID],
			);

			const prodRes = await client.query(
				`INSERT INTO public.products (org_id, id, category_id, sku, name, current_price)
				 SELECT $1, id, category_id, sku, name, current_price
				 FROM public.products
				 WHERE org_id = $2
				 ON CONFLICT (org_id, id) DO NOTHING`,
				[targetOrgId, SOURCE_ORG_ID],
			);

			const orderRes = await client.query(
				`INSERT INTO public.orders (org_id, id, customer_id, order_number, order_date, status)
				 SELECT $1, id, customer_id, order_number, order_date, status
				 FROM public.orders
				 WHERE org_id = $2
				 ON CONFLICT (org_id, id) DO NOTHING`,
				[targetOrgId, SOURCE_ORG_ID],
			);

			const itemRes = await client.query(
				`INSERT INTO public.order_items (org_id, id, order_id, product_id, line_number, quantity, unit_price)
				 SELECT $1, id, order_id, product_id, line_number, quantity, unit_price
				 FROM public.order_items
				 WHERE org_id = $2
				 ON CONFLICT (org_id, id) DO NOTHING`,
				[targetOrgId, SOURCE_ORG_ID],
			);

			await client.query("COMMIT");

			console.log(`Seeded org "${targetOrgId}" from "${SOURCE_ORG_ID}":`);
			console.log(`  categories:  ${catRes.rowCount ?? 0} inserted`);
			console.log(`  customers:   ${custRes.rowCount ?? 0} inserted`);
			console.log(`  products:    ${prodRes.rowCount ?? 0} inserted`);
			console.log(`  orders:      ${orderRes.rowCount ?? 0} inserted`);
			console.log(`  order_items: ${itemRes.rowCount ?? 0} inserted`);
		} catch (error) {
			await client.query("ROLLBACK").catch(() => undefined);
			throw error;
		}
	} finally {
		await client.end().catch((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			console.error("Error closing Postgres client:", message);
		});
	}
}

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`Seed failed: ${message}`);
	process.exitCode = 1;
});
