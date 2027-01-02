import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import { createCimdFetcher } from "../src/cimd-fetch.ts";

const BASE_URL = "http://localhost:8787";
const MCP_URL = `${BASE_URL}/mcp`;

const annotationsSchema = z.object({
	readOnlyHint: z.boolean().optional(),
	destructiveHint: z.boolean().optional(),
	idempotentHint: z.boolean().optional(),
	openWorldHint: z.boolean().optional(),
});

const listedToolSchema = z.object({
	name: z.string(),
	title: z.string().optional(),
	description: z.string().optional(),
	inputSchema: z.looseObject({}).optional(),
	outputSchema: z.looseObject({}).optional(),
	annotations: annotationsSchema.optional(),
});

const jsonRpcResponseSchema = z.object({
	jsonrpc: z.literal("2.0"),
	id: z.union([z.number(), z.string(), z.null()]),
	result: z
		.object({
			tools: z.array(listedToolSchema).optional(),
			resources: z.array(z.looseObject({ uri: z.string() })).optional(),
			resourceTemplates: z.array(z.looseObject({ uriTemplate: z.string() })).optional(),
			contents: z.array(z.object({ uri: z.string(), text: z.string().optional() })).optional(),
			prompts: z.array(z.looseObject({ name: z.string() })).optional(),
			content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
			structuredContent: z.looseObject({}).optional(),
			isError: z.boolean().optional(),
			capabilities: z.looseObject({}).optional(),
		})
		.optional(),
	error: z
		.object({
			code: z.number(),
			message: z.string(),
			data: z.unknown().optional(),
		})
		.optional(),
});

const createOutputSchema = z.object({
	note: z.object({ id: z.string() }),
	storageConsistency: z.literal("eventual"),
});

const listOutputSchema = z.object({
	notes: z.array(z.object({ id: z.string(), title: z.string() })),
	returnedCount: z.number(),
});

const membersOutputSchema = z.object({
	orgId: z.string(),
	members: z.array(
		z.object({
			userId: z.string(),
			email: z.string(),
			role: z.enum(["member", "admin"]),
		}),
	),
	returnedCount: z.number(),
});

const tokenResponseSchema = z.object({
	access_token: z.string(),
	token_type: z.string(),
});

type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;

interface McpCallParams {
	name?: string;
	uri?: string;
	arguments?: object;
}

interface TestUserSession {
	userId: string;
	orgId: string;
	email: string;
	cookie: string;
	accessToken: string;
}

function splitSqlStatements(sql: string): Array<string> {
	return sql
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

function extractCookies(response: Response): string {
	const setCookies = response.headers.getSetCookie?.() ?? [];
	return setCookies.map((header) => header.split(";")[0]).filter(Boolean).join("; ");
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
	const randomBytes = new Uint8Array(32);
	crypto.getRandomValues(randomBytes);
	const verifier = toBase64Url(randomBytes);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return { verifier, challenge: toBase64Url(new Uint8Array(digest)) };
}

async function registerDcrClient(name: string): Promise<string> {
	const response = await exports.default.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: BASE_URL,
		},
		body: JSON.stringify({
			client_name: name,
			redirect_uris: ["https://client.example.test/callback"],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	const data = (await response.json()) as { client_id?: string; error_description?: string };
	if (!response.ok || !data.client_id) {
		throw new Error(`DCR failed (${response.status}): ${JSON.stringify(data)}`);
	}
	return data.client_id;
}

async function signUpAndIssueToken(
	clientId: string,
	name: string,
	email: string,
	password: string,
): Promise<TestUserSession> {
	const signUpRes = await exports.default.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: BASE_URL,
		},
		body: JSON.stringify({ name, email, password }),
	});
	const signUpBody = (await signUpRes.json()) as { user?: { id: string } };
	if (!signUpRes.ok || !signUpBody.user?.id) {
		throw new Error(`Sign-up failed (${signUpRes.status}): ${JSON.stringify(signUpBody)}`);
	}
	const userId = signUpBody.user.id;
	const cookie = extractCookies(signUpRes);

	const membership = await env.AUTH_DB.prepare(
		"SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
	)
		.bind(userId)
		.first<{ organizationId: string }>();
	if (!membership) {
		throw new Error(`Expected personal company membership for user ${userId}.`);
	}

	const accessToken = await issueTokenForSession(clientId, cookie);
	return {
		userId,
		orgId: membership.organizationId,
		email,
		cookie,
		accessToken,
	};
}

async function issueTokenForSession(clientId: string, cookie: string): Promise<string> {
	const { verifier, challenge } = await createPkcePair();
	const authorizeUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientId);
	authorizeUrl.searchParams.set("redirect_uri", "https://client.example.test/callback");
	authorizeUrl.searchParams.set("scope", "openid profile email notes:read notes:write");
	authorizeUrl.searchParams.set("resource", MCP_URL);
	authorizeUrl.searchParams.set("code_challenge", challenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");
	authorizeUrl.searchParams.set("state", crypto.randomUUID());

	const authRes = await exports.default.fetch(authorizeUrl.toString(), {
		method: "GET",
		headers: { cookie },
		redirect: "manual",
	});

	let location = authRes.headers.get("location") ?? "";
	if (!location) {
		const body = await authRes.text();
		throw new Error(`Authorize did not redirect (${authRes.status}): ${body}`);
	}

	let redirectUrl = new URL(location, BASE_URL);
	if (redirectUrl.pathname === "/consent") {
		const oauthQuery = redirectUrl.search.slice(1);
		const consentRes = await exports.default.fetch(`${BASE_URL}/api/auth/oauth2/consent`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie,
				origin: BASE_URL,
			},
			body: JSON.stringify({
				accept: true,
				oauth_query: oauthQuery,
			}),
		});
		const consentBody = (await consentRes.json()) as { url?: string };
		if (!consentRes.ok || !consentBody.url) {
			throw new Error(`Consent failed (${consentRes.status}): ${JSON.stringify(consentBody)}`);
		}
		redirectUrl = new URL(consentBody.url, BASE_URL);
	}

	const code = redirectUrl.searchParams.get("code");
	if (!code) {
		throw new Error(`Expected authorization code in ${redirectUrl.toString()}`);
	}

	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		redirect_uri: "https://client.example.test/callback",
		client_id: clientId,
		code_verifier: verifier,
		resource: MCP_URL,
	});

	const tokenRes = await exports.default.fetch(`${BASE_URL}/api/auth/oauth2/token`, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			origin: BASE_URL,
		},
		body: tokenBody.toString(),
	});
	const rawToken = await tokenRes.json();
	if (!tokenRes.ok) {
		throw new Error(`Token exchange failed (${tokenRes.status}): ${JSON.stringify(rawToken)}`);
	}
	return tokenResponseSchema.parse(rawToken).access_token;
}

async function postMcp(
	id: number,
	method: string,
	params: McpCallParams = {},
	accessToken?: string,
): Promise<{ response: Response; body: JsonRpcResponse }> {
	const headers: Record<string, string> = {
		host: "localhost:8787",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-method": method,
	};
	if (accessToken) {
		headers.authorization = `Bearer ${accessToken}`;
	}
	if (method === "resources/read" && typeof params.uri === "string") {
		headers["mcp-name"] = params.uri;
	} else if (typeof params.name === "string") {
		headers["mcp-name"] = params.name;
	}

	const response = await exports.default.fetch(MCP_URL, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});

	const contentType = response.headers.get("content-type") ?? "";
	let rawJson: unknown;
	if (contentType.includes("text/event-stream")) {
		const raw = await response.text();
		const dataLine = raw.split("\n").find((line) => line.startsWith("data: "));
		if (!dataLine) {
			throw new Error(`No SSE data line in response: ${raw}`);
		}
		rawJson = JSON.parse(dataLine.slice("data: ".length));
	} else {
		rawJson = await response.json();
	}

	return { response, body: jsonRpcResponseSchema.parse(rawJson) };
}

describe("learn-mcp-step-04 auth & multi-tenant notes MCP server", () => {
	let clientId = "";
	let alice: TestUserSession;
	let bobSameOrgMember: TestUserSession;
	let carolOtherOrgAdmin: TestUserSession;

	beforeAll(async () => {
		const statements = splitSqlStatements(migrationSql).map((sql) => env.AUTH_DB.prepare(sql));
		await env.AUTH_DB.batch(statements);

		clientId = await registerDcrClient("Vitest MCP Client");
		alice = await signUpAndIssueToken(
			clientId,
			"Alice Admin",
			"alice@stockroom.test",
			"Str0ngPass!Alice",
		);

		// Create Bob with his personal company, then move him into Alice's company as a "member".
		const bobInitial = await signUpAndIssueToken(
			clientId,
			"Bob Member",
			"bob@stockroom.test",
			"Str0ngPass!Bob12",
		);
		await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(bobInitial.userId).run();
		await env.AUTH_DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		)
			.bind(crypto.randomUUID(), alice.orgId, bobInitial.userId, "member", new Date().toISOString())
			.run();
		await env.AUTH_DB.prepare("UPDATE session SET activeOrganizationId = ? WHERE userId = ?")
			.bind(alice.orgId, bobInitial.userId)
			.run();
		bobSameOrgMember = {
			...bobInitial,
			orgId: alice.orgId,
			accessToken: await issueTokenForSession(clientId, bobInitial.cookie),
		};

		carolOtherOrgAdmin = await signUpAndIssueToken(
			clientId,
			"Carol OtherOrg",
			"carol@other.test",
			"Str0ngPass!Carol",
		);
	}, 60_000);

	it("returns 404 for unknown routes", async () => {
		const response = await exports.default.fetch(`${BASE_URL}/other`);
		expect(response.status).toBe(404);
	});

	it("serves OAuth protected resource and authorization server discovery metadata", async () => {
		const prmRes = await exports.default.fetch(
			`${BASE_URL}/.well-known/oauth-protected-resource/mcp`,
		);
		expect(prmRes.status).toBe(200);
		const prm = (await prmRes.json()) as {
			resource?: string;
			authorization_servers?: Array<string>;
		};
		expect(prm.resource).toBe(MCP_URL);
		expect(prm.authorization_servers?.length).toBeGreaterThan(0);

		const asRes = await exports.default.fetch(
			`${BASE_URL}/.well-known/oauth-authorization-server/api/auth`,
		);
		const asResRoot =
			asRes.status === 200
				? asRes
				: await exports.default.fetch(`${BASE_URL}/.well-known/oauth-authorization-server`);
		expect(asResRoot.status).toBe(200);
		const asMeta = (await asResRoot.json()) as {
			client_id_metadata_document_supported?: boolean;
			registration_endpoint?: string;
		};
		expect(asMeta.client_id_metadata_document_supported).toBe(true);
		expect(asMeta.registration_endpoint).toBeTruthy();
	});

	it("rejects unauthenticated /mcp requests with 401 and WWW-Authenticate discovery metadata", async () => {
		const { response, body } = await postMcp(1, "tools/list");
		expect(response.status).toBe(401);
		const wwwAuth = response.headers.get("www-authenticate") ?? "";
		expect(wwwAuth).toContain("Bearer");
		expect(wwwAuth).toContain("resource_metadata=");
		expect(body.error).toBeDefined();
	});

	it("rejects invalid bearer tokens with 401", async () => {
		const { response } = await postMcp(2, "tools/list", {}, "not-a-valid-jwt");
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("Bearer");
	});

	it("lists all five tools including admin-only list_company_members", async () => {
		const { response, body } = await postMcp(3, "tools/list", {}, alice.accessToken);
		expect(response.status).toBe(200);
		expect(body.error).toBeUndefined();
		const names = (body.result?.tools ?? []).map((t) => t.name).sort();
		expect(names).toEqual([
			"create_note",
			"delete_note",
			"get_note",
			"list_company_members",
			"list_notes",
		]);
		const listMembersTool = (body.result?.tools ?? []).find(
			(t) => t.name === "list_company_members",
		);
		// Ensure no tool accepts orgId or userId from the model.
		const props = (listMembersTool?.inputSchema as { properties?: Record<string, unknown> })
			?.properties;
		expect(props ? Object.keys(props) : []).toEqual([]);
	});

	it("scopes notes strictly by org:<orgId>:user:<userId>:note:<noteId> across users and companies", async () => {
		const created = await postMcp(
			10,
			"tools/call",
			{
				name: "create_note",
				arguments: {
					title: "Alice private pricing note",
					body: "Confidential discount terms for Alice.",
					tag: "pricing",
					customer: "Karachi Foods",
				},
			},
			alice.accessToken,
		);
		expect(created.response.status).toBe(200);
		expect(created.body.result?.isError).not.toBe(true);
		const noteId = createOutputSchema.parse(created.body.result?.structuredContent).note.id;

		// Verify the exact Workers KV key format.
		const expectedKey = `org:${alice.orgId}:user:${alice.userId}:note:${noteId}`;
		const stored = await env.NOTES.get(expectedKey, "json");
		expect(stored).not.toBeNull();

		// Alice can read her own note.
		const aliceRead = await postMcp(
			11,
			"tools/call",
			{ name: "get_note", arguments: { id: noteId } },
			alice.accessToken,
		);
		expect(aliceRead.body.result?.isError).not.toBe(true);

		// Bob in the SAME company cannot read, list, delete, or fetch Alice's note resource.
		const bobGet = await postMcp(
			12,
			"tools/call",
			{ name: "get_note", arguments: { id: noteId } },
			bobSameOrgMember.accessToken,
		);
		expect(bobGet.body.result?.isError).toBe(true);

		const bobList = await postMcp(
			13,
			"tools/call",
			{ name: "list_notes", arguments: {} },
			bobSameOrgMember.accessToken,
		);
		expect(listOutputSchema.parse(bobList.body.result?.structuredContent).returnedCount).toBe(0);

		const bobDelete = await postMcp(
			14,
			"tools/call",
			{ name: "delete_note", arguments: { id: noteId } },
			bobSameOrgMember.accessToken,
		);
		expect(bobDelete.body.result?.isError).toBe(true);

		const bobResource = await postMcp(
			15,
			"resources/read",
			{ uri: `note://${noteId}` },
			bobSameOrgMember.accessToken,
		);
		expect(bobResource.body.error).toBeDefined();

		// Carol in a DIFFERENT company cannot read or list Alice's note either.
		const carolGet = await postMcp(
			16,
			"tools/call",
			{ name: "get_note", arguments: { id: noteId } },
			carolOtherOrgAdmin.accessToken,
		);
		expect(carolGet.body.result?.isError).toBe(true);

		const carolList = await postMcp(
			17,
			"tools/call",
			{ name: "list_notes", arguments: {} },
			carolOtherOrgAdmin.accessToken,
		);
		expect(listOutputSchema.parse(carolList.body.result?.structuredContent).returnedCount).toBe(0);

		// Clean up Alice's note.
		const aliceDelete = await postMcp(
			18,
			"tools/call",
			{ name: "delete_note", arguments: { id: noteId } },
			alice.accessToken,
		);
		expect(aliceDelete.body.result?.isError).not.toBe(true);
	});

	it("blocks members from list_company_members with a 403-style error and allows admins", async () => {
		const memberRes = await postMcp(
			20,
			"tools/call",
			{ name: "list_company_members", arguments: {} },
			bobSameOrgMember.accessToken,
		);
		expect(memberRes.response.status).toBe(200);
		expect(memberRes.body.result?.isError).toBe(true);
		expect(memberRes.body.result?.content?.[0]?.text).toContain("403");

		const adminRes = await postMcp(
			21,
			"tools/call",
			{ name: "list_company_members", arguments: {} },
			alice.accessToken,
		);
		expect(adminRes.response.status).toBe(200);
		expect(adminRes.body.result?.isError).not.toBe(true);
		const parsed = membersOutputSchema.parse(adminRes.body.result?.structuredContent);
		expect(parsed.orgId).toBe(alice.orgId);
		expect(parsed.returnedCount).toBe(2);
		expect(parsed.members.map((m) => m.email).sort()).toEqual([
			"alice@stockroom.test",
			"bob@stockroom.test",
		]);
		// Carol must not appear in Alice's company member list.
		expect(parsed.members.some((m) => m.email === "carol@other.test")).toBe(false);
	});

	it("enforces role demotion immediately on the next request without re-issuing the token", async () => {
		await env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?")
			.bind("member", alice.orgId, alice.userId)
			.run();
		try {
			const demotedRes = await postMcp(
				22,
				"tools/call",
				{ name: "list_company_members", arguments: {} },
				alice.accessToken,
			);
			expect(demotedRes.body.result?.isError).toBe(true);
			expect(demotedRes.body.result?.content?.[0]?.text).toContain("403");
		} finally {
			await env.AUTH_DB.prepare(
				"UPDATE member SET role = ? WHERE organizationId = ? AND userId = ?",
			)
				.bind("admin", alice.orgId, alice.userId)
				.run();
		}
	});

	it("refuses 301/302/303/307/308 redirects in CIMD fetcher while allowing 304 Not Modified", async () => {
		for (const status of [301, 302, 303, 307, 308]) {
			const fetcher = createCimdFetcher(
				async () =>
					new Response(null, {
						status,
						headers: { location: "https://evil.example.test/client.json" },
					}),
			);
			await expect(fetcher("https://claude.ai/oauth/client.json")).rejects.toThrow(
				`HTTP ${status}`,
			);
		}

		const notModifiedFetcher = createCimdFetcher(
			async () => new Response(null, { status: 304, headers: { etag: '"v1"' } }),
		);
		const res304 = await notModifiedFetcher("https://claude.ai/oauth/client.json", {
			headers: { "If-None-Match": '"v1"' },
		});
		expect(res304.status).toBe(304);

		// Reject non-HTTPS and private IP literals before issuing a network call.
		const neverCalled = createCimdFetcher(async () => {
			throw new Error("Should not call fetchImpl for unsafe URL");
		});
		await expect(neverCalled("http://claude.ai/oauth/client.json")).rejects.toThrow("HTTPS");
		await expect(neverCalled("https://127.0.0.1/client.json")).rejects.toThrow("not allowed");
		await expect(neverCalled("https://169.254.169.254/latest/meta-data")).rejects.toThrow(
			"not allowed",
		);
	});
});
