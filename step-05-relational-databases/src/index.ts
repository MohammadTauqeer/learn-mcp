import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
	createAuth,
	createProtectedMcpHandler,
	listCompanyMembers,
	resolveVerifiedIdentity,
	type VerifiedMcpIdentity,
} from "./auth.ts";
import {
	renderConsentPage,
	renderSelectOrgPage,
	renderSignInPage,
	renderSignUpPage,
} from "./auth-pages.ts";
import { withDbClient } from "./db.ts";
import {
	businessQuestionSchema,
	compareDesigns,
	describeSalesSchema,
	runBusinessQuestion,
} from "./sales-queries.ts";

// Per-request identity store so the module-level stateless createMcpHandler never shares caller state.
const identityStorage = new AsyncLocalStorage<VerifiedMcpIdentity>();

function requireIdentity(): VerifiedMcpIdentity {
	const identity = identityStorage.getStore();
	if (!identity) {
		throw new Error("Missing verified identity for this MCP request.");
	}
	return identity;
}

function toolError(message: string) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

function formatDbError(action: string, error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/DATABASE_URL/i.test(message)) {
		return `DATABASE_URL is not configured yet. Set it in .dev.vars locally or as a Worker secret for production, then retry ${action}.`;
	}
	return `Could not ${action} from Neon Postgres right now. Verify migrations ran and retry.`;
}

const queryRowSchema = z.record(
	z.string(),
	z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

const describeSchemaInputSchema = z.object({});

const schemaColumnSchema = z.object({
	name: z.string(),
	dataType: z.string(),
	nullable: z.boolean(),
	defaultValue: z.string().nullable(),
	comment: z.string().nullable(),
});

const schemaForeignKeySchema = z.object({
	constraintName: z.string(),
	columns: z.array(z.string()),
	referencedTable: z.string(),
	referencedColumns: z.array(z.string()),
	onDelete: z.string(),
});

const schemaTableSchema = z.object({
	schema: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	columns: z.array(schemaColumnSchema),
	primaryKey: z.array(z.string()),
	uniqueConstraints: z.array(
		z.object({
			name: z.string(),
			columns: z.array(z.string()),
		}),
	),
	checkConstraints: z.array(
		z.object({
			name: z.string(),
			definition: z.string(),
		}),
	),
	foreignKeys: z.array(schemaForeignKeySchema),
});

const describeSchemaOutputSchema = z.object({
	tables: z.array(schemaTableSchema),
	tenantDesignNote: z.string(),
});

const answerBusinessQuestionInputSchema = z.object({
	question: businessQuestionSchema.describe(
		"Named fixed parameterized SQL query to run against your company's normalized 3NF sales tables. Arbitrary SQL is never accepted.",
	),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("Maximum number of result rows to return (1 to 50). Defaults to 20."),
});

const answerBusinessQuestionOutputSchema = z.object({
	orgId: z.string(),
	question: businessQuestionSchema,
	title: z.string(),
	description: z.string(),
	rows: z.array(queryRowSchema),
	rowCount: z.number().int().min(0),
	orgHasSeededData: z.boolean(),
});

const compareDesignsInputSchema = z.object({
	question: businessQuestionSchema.describe(
		"Named business question to run against both the raw unnormalized staging.flat_sales spreadsheet and your company's normalized 3NF tables.",
	),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("Maximum number of rows to fetch from each design (1 to 50). Defaults to 20."),
});

const compareDesignsOutputSchema = z.object({
	orgId: z.string(),
	question: businessQuestionSchema,
	title: z.string(),
	anomalyHint: z.string(),
	orgHasSeededData: z.boolean(),
	rowsMatch: z.boolean(),
	onlyInFlat: z.array(z.string()),
	onlyInNormalized: z.array(z.string()),
	valueDifferences: z.array(
		z.object({
			key: z.string(),
			column: z.string(),
			flatValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
			normalizedValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
		}),
	),
	anomalies: z.object({
		multiProductFlatRows: z.array(
			z.object({
				orderNumber: z.string(),
				productCode: z.string(),
				categoryName: z.string(),
			}),
		),
		conflictingCustomerCities: z.array(
			z.object({
				customerCode: z.string(),
				customerName: z.string(),
				cities: z.array(z.string()),
			}),
		),
		productsWithPriceChanges: z.array(
			z.object({
				sku: z.string(),
				name: z.string(),
				salePrices: z.array(z.string()),
				currentPrice: z.string(),
			}),
		),
	}),
	normalizedRows: z.array(queryRowSchema),
	flatRows: z.array(queryRowSchema),
});

const listCompanyMembersInputSchema = z.object({});

const companyMemberSchema = z.object({
	userId: z.string(),
	name: z.string(),
	email: z.string(),
	role: z.enum(["member", "admin"]),
	createdAt: z.string().datetime(),
});

const listCompanyMembersOutputSchema = z.object({
	orgId: z.string(),
	members: z.array(companyMemberSchema),
	returnedCount: z.number().int().min(0),
});

function formatRowsAsTableText(rows: Array<Record<string, unknown>>): string {
	if (rows.length === 0) {
		return "(no rows)";
	}
	return rows.map((row) => `- ${JSON.stringify(row)}`).join("\n");
}

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-05",
		version: "0.5.0",
	});

	server.registerTool(
		"describe_schema",
		{
			title: "Describe normalized sales schema",
			description:
				"Inspect the normalized 3NF Stockroom sales database schema in Neon Postgres (categories, customers, products, orders, order_items): columns, data types, comments, primary keys, unique constraints, check constraints, and foreign keys including org_id. Returns schema metadata only (no sample rows). Use this when the user asks how the database is designed, how tables relate, or which constraints enforce integrity.",
			inputSchema: describeSchemaInputSchema,
			outputSchema: describeSchemaOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				requireIdentity();
				const schema = await withDbClient(env.DATABASE_URL, (client) =>
					describeSalesSchema(client),
				);

				const lines: Array<string> = [
					"Normalized 3NF sales tables (public schema):",
					schema.tenantDesignNote,
					"",
				];
				for (const table of schema.tables) {
					lines.push(`Table public.${table.name}`);
					if (table.description) {
						lines.push(`  Purpose: ${table.description}`);
					}
					lines.push(`  PK: (${table.primaryKey.join(", ")})`);
					for (const col of table.columns) {
						const nullability = col.nullable ? "NULL" : "NOT NULL";
						const comment = col.comment ? ` — ${col.comment}` : "";
						lines.push(`  - ${col.name}: ${col.dataType} ${nullability}${comment}`);
					}
					for (const fk of table.foreignKeys) {
						lines.push(
							`  FK: (${fk.columns.join(", ")}) -> ${fk.referencedTable}(${fk.referencedColumns.join(", ")}) ON DELETE ${fk.onDelete}`,
						);
					}
					for (const uq of table.uniqueConstraints) {
						lines.push(`  UNIQUE: (${uq.columns.join(", ")})`);
					}
					lines.push("");
				}

				return {
					content: [{ type: "text", text: lines.join("\n").trim() }],
					structuredContent: schema,
				};
			} catch (error) {
				console.error("describe_schema error:", error instanceof Error ? error.message : String(error));
				return toolError(formatDbError("describe the schema", error));
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a sales business question",
			description:
				"Answer one of ten fixed, reviewed, parameterized sales questions from your signed-in company's normalized 3NF Neon Postgres tables (org_id comes solely from your verified token; never accepts SQL from the model). Supported questions: monthly_revenue, quarterly_revenue, top_products, best_customers, revenue_by_category, average_order_value, repeat_customers, orders_by_city, product_sales_summary, low_volume_products. Use this for exact sales metrics and rankings.",
			inputSchema: answerBusinessQuestionInputSchema,
			outputSchema: answerBusinessQuestionOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, limit }) => {
			try {
				const identity = requireIdentity();
				const result = await withDbClient(env.DATABASE_URL, (client) =>
					runBusinessQuestion(client, identity.orgId, question, limit),
				);

				const orgHasSeededData = result.rowCount > 0;
				const emptyHint = orgHasSeededData
					? ""
					: `\n\nNo sales rows found for company "${identity.orgId}". Run "npm run db:seed -- ${identity.orgId}" to copy the demo 2026 sales dataset into this company.`;

				return {
					content: [
						{
							type: "text",
							text: [
								`${result.title} (${result.question}) — company ${identity.orgId}`,
								result.description,
								`Returned ${result.rowCount} row${result.rowCount === 1 ? "" : "s"}:`,
								formatRowsAsTableText(result.rows),
							].join("\n") + emptyHint,
						},
					],
					structuredContent: {
						orgId: identity.orgId,
						question: result.question,
						title: result.title,
						description: result.description,
						rows: result.rows,
						rowCount: result.rowCount,
						orgHasSeededData,
					},
				};
			} catch (error) {
				console.error(
					"answer_business_question error:",
					error instanceof Error ? error.message : String(error),
				);
				return toolError(formatDbError("run that business question", error));
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare flat spreadsheet vs 3NF design",
			description:
				"Run one of the ten named business questions against BOTH the raw unnormalized staging.flat_sales spreadsheet and your signed-in company's normalized 3NF tables, then report row differences and concrete anomalies (multi-product 1NF violations, conflicting customer cities from update anomalies, and mid-year product price changes showing why order_items.unit_price is kept on purpose). Use this when the user asks why normalization matters or why the old spreadsheet gives conflicting answers.",
			inputSchema: compareDesignsInputSchema,
			outputSchema: compareDesignsOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, limit }) => {
			try {
				const identity = requireIdentity();
				const comparison = await withDbClient(env.DATABASE_URL, (client) =>
					compareDesigns(client, identity.orgId, question, limit),
				);

				const lines: Array<string> = [
					`Design comparison: ${comparison.title} (${comparison.question})`,
					`Normalized scope: company ${identity.orgId} (vs shared demo staging.flat_sales)`,
					`Rows match: ${comparison.rowsMatch ? "yes" : "no"}`,
					`Why it matters: ${comparison.anomalyHint}`,
				];

				if (!comparison.orgHasSeededData) {
					lines.push(
						`Note: company "${identity.orgId}" has no seeded sales rows yet. Run "npm run db:seed -- ${identity.orgId}" to compare against your own company's normalized tables.`,
					);
				}
				if (comparison.onlyInFlat.length > 0) {
					lines.push(`Only in flat spreadsheet: ${comparison.onlyInFlat.join(" | ")}`);
				}
				if (comparison.onlyInNormalized.length > 0) {
					lines.push(`Only in normalized 3NF: ${comparison.onlyInNormalized.join(" | ")}`);
				}
				if (comparison.valueDifferences.length > 0) {
					lines.push(`Value differences (${comparison.valueDifferences.length}):`);
					for (const diff of comparison.valueDifferences.slice(0, 15)) {
						lines.push(
							`  - ${diff.key} [${diff.column}]: flat=${String(diff.flatValue)} vs 3NF=${String(diff.normalizedValue)}`,
						);
					}
				}
				if (comparison.anomalies.conflictingCustomerCities.length > 0) {
					lines.push("Detected city update anomalies in staging.flat_sales:");
					for (const c of comparison.anomalies.conflictingCustomerCities) {
						lines.push(`  - ${c.customerCode} (${c.customerName}): ${c.cities.join(", ")}`);
					}
				}
				if (comparison.anomalies.multiProductFlatRows.length > 0) {
					lines.push(
						`Detected multi-product cells (1NF violations) in staging.flat_sales: ${comparison.anomalies.multiProductFlatRows.length} rows`,
					);
				}
				if (comparison.anomalies.productsWithPriceChanges.length > 0) {
					lines.push("Products with historical sale price != current catalog price (deliberate copy on purpose):");
					for (const p of comparison.anomalies.productsWithPriceChanges) {
						lines.push(
							`  - ${p.sku} (${p.name}): sold at [${p.salePrices.join(", ")}], current_price=${p.currentPrice}`,
						);
					}
				}

				return {
					content: [{ type: "text", text: lines.join("\n") }],
					structuredContent: {
						orgId: identity.orgId,
						...comparison,
					},
				};
			} catch (error) {
				console.error("compare_designs error:", error instanceof Error ? error.message : String(error));
				return toolError(formatDbError("compare designs", error));
			}
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members (admin only)",
			description:
				"Admin only: list the members and roles in your signed-in company (resolved from your verified token, never from arguments). Returns a 403 Forbidden error if your current role in the company is not 'admin'.",
			inputSchema: listCompanyMembersInputSchema,
			outputSchema: listCompanyMembersOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			try {
				const identity = requireIdentity();
				// Role is looked up live in D1 on every request, so demotion takes effect immediately.
				if (identity.role !== "admin") {
					return toolError(
						"403 Forbidden: Only company admins can call list_company_members. Your current role in this company is 'member'. Ask an admin to view the member list or update your role.",
					);
				}

				const members = await listCompanyMembers(env.AUTH_DB, identity.orgId);
				const lines = members.map(
					(member) => `- ${member.name} <${member.email}> (${member.role})`,
				);

				return {
					content: [
						{
							type: "text",
							text: [
								`Returned ${members.length} member${members.length === 1 ? "" : "s"} for company ${identity.orgId}:`,
								...lines,
							].join("\n"),
						},
					],
					structuredContent: {
						orgId: identity.orgId,
						members,
						returnedCount: members.length,
					},
				};
			} catch {
				return toolError(
					"Could not list company members right now. Wait a moment and retry list_company_members.",
				);
			}
		},
	);

	return server;
}

// Stateless handler created once at module level; each request gets a fresh McpServer instance.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

function isAuthRoute(pathname: string): boolean {
	return (
		pathname === "/api/auth" ||
		pathname.startsWith("/api/auth/") ||
		pathname === "/oauth2" ||
		pathname.startsWith("/oauth2/") ||
		pathname === "/.well-known/oauth-authorization-server" ||
		pathname.startsWith("/.well-known/oauth-authorization-server/") ||
		pathname === "/.well-known/oauth-protected-resource" ||
		pathname.startsWith("/.well-known/oauth-protected-resource/") ||
		pathname === "/.well-known/openid-configuration" ||
		pathname.startsWith("/.well-known/openid-configuration/")
	);
}

function forbiddenJsonRpcResponse(message: string): Response {
	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: {
				code: -32001,
				message,
			},
			id: null,
		}),
		{
			status: 403,
			headers: { "content-type": "application/json" },
		},
	);
}

export default {
	async fetch(request: Request, envArg: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const { pathname } = url;

		if (pathname === "/sign-in" && (request.method === "GET" || request.method === "HEAD")) {
			return renderSignInPage(url);
		}
		if (pathname === "/sign-up" && (request.method === "GET" || request.method === "HEAD")) {
			return renderSignUpPage(url);
		}
		if (pathname === "/select-org" && (request.method === "GET" || request.method === "HEAD")) {
			return renderSelectOrgPage();
		}
		if (pathname === "/consent" && (request.method === "GET" || request.method === "HEAD")) {
			return renderConsentPage(url);
		}

		if (isAuthRoute(pathname)) {
			const auth = createAuth(envArg);
			return auth.handler(request);
		}

		if (pathname === "/mcp") {
			// Allow CORS preflight through without a bearer token.
			if (request.method === "OPTIONS") {
				return mcpHandler(request, envArg, ctx);
			}

			const protectedHandler = createProtectedMcpHandler(envArg, async (req, claims) => {
				const identity = await resolveVerifiedIdentity(envArg.AUTH_DB, claims);
				if (!identity) {
					return forbiddenJsonRpcResponse(
						"403 Forbidden: Your account is not an active member of the company bound to this token.",
					);
				}
				return identityStorage.run(identity, () => mcpHandler(req, envArg, ctx));
			});
			return protectedHandler(request);
		}

		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
