import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { z } from "zod";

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
			content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
			structuredContent: z.looseObject({}).optional(),
			isError: z.boolean().optional(),
		})
		.optional(),
	error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const noteSummarySchema = z.object({
	id: z.string(),
	title: z.string(),
	tag: z.string(),
	customer: z.string().nullable(),
	createdAt: z.string(),
	preview: z.string(),
});

const storedNoteSchema = z.object({
	id: z.string(),
	title: z.string(),
	body: z.string(),
	tag: z.string(),
	customer: z.string().nullable(),
	createdAt: z.string(),
});

const createOutputSchema = z.object({
	note: z.object({ id: z.string() }),
	storageConsistency: z.literal("eventual"),
});

const getOutputSchema = z.object({
	note: storedNoteSchema,
	dataNotice: z.string(),
});

const listOutputSchema = z.object({
	notes: z.array(noteSummarySchema),
	returnedCount: z.number(),
	hasMore: z.boolean(),
	nextCursor: z.string().nullable(),
});

const deleteOutputSchema = z.object({
	deleted: z.literal(true),
	id: z.string(),
	title: z.string(),
	storageConsistency: z.literal("eventual"),
});

type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;

interface McpCallParams {
	name?: string;
	arguments?: object;
}

async function postMcp(
	id: number,
	method: string,
	params: McpCallParams = {},
): Promise<{ response: Response; body: JsonRpcResponse }> {
	const headers: Record<string, string> = {
		host: "localhost",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-method": method,
	};
	if (typeof params.name === "string") {
		headers["mcp-name"] = params.name;
	}

	const response = await exports.default.fetch("http://localhost/mcp", {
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

async function createNote(
	id: number,
	args: {
		title: string;
		body: string;
		tag?: "lead" | "follow-up" | "pricing" | "support" | "general";
		customer?: string;
	},
): Promise<{ response: Response; body: JsonRpcResponse; noteId: string }> {
	const { response, body } = await postMcp(id, "tools/call", {
		name: "create_note",
		arguments: args,
	});
	const parsed = createOutputSchema.parse(body.result?.structuredContent);
	return { response, body, noteId: parsed.note.id };
}

describe("learn-mcp-step-02 notes MCP server", () => {
	it("returns 404 for routes other than /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/other");
		expect(response.status).toBe(404);
	});

	it("lists the four notes tools with schemas, descriptions, and annotations", async () => {
		const { response, body } = await postMcp(1, "tools/list");
		expect(response.status).toBe(200);
		expect(response.headers.get("mcp-session-id")).toBeNull();
		expect(body.error).toBeUndefined();

		const tools = body.result?.tools ?? [];
		const toolNames = tools.map((tool) => tool.name).sort();
		expect(toolNames).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);

		const byName = new Map(tools.map((tool) => [tool.name, tool]));
		for (const tool of tools) {
			expect(tool.title).toBeTruthy();
			expect(tool.description?.length).toBeGreaterThan(20);
			expect(tool.inputSchema).toBeDefined();
			expect(tool.outputSchema).toBeDefined();
		}

		expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
		expect(byName.get("list_notes")?.annotations?.destructiveHint).toBe(false);
		expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
		expect(byName.get("get_note")?.annotations?.destructiveHint).toBe(false);
		expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
		expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
		expect(byName.get("delete_note")?.annotations?.readOnlyHint).toBe(false);
		expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
	});

	it("creates, lists, reads, and deletes a note in Workers KV", async () => {
		const created = await createNote(10, {
			title: "Karachi Foods price list",
			body: "Called Ali at Karachi Foods. Wants the updated wholesale price list on Friday morning.",
			tag: "pricing",
			customer: "Karachi Foods",
		});
		expect(created.response.status).toBe(200);
		expect(created.response.headers.get("mcp-session-id")).toBeNull();
		expect(created.body.result?.isError).not.toBe(true);
		expect(created.noteId).toMatch(/^note_[0-9a-f]{12}$/);
		expect(created.body.result?.content?.[0]?.text).toContain(created.noteId);
		const createdStructured = createOutputSchema.parse(created.body.result?.structuredContent);
		expect(createdStructured.storageConsistency).toBe("eventual");

		const fetched = await postMcp(11, "tools/call", {
			name: "get_note",
			arguments: { id: created.noteId },
		});
		expect(fetched.response.status).toBe(200);
		expect(fetched.body.result?.isError).not.toBe(true);
		const fetchedStructured = getOutputSchema.parse(fetched.body.result?.structuredContent);
		expect(fetchedStructured.note.id).toBe(created.noteId);
		expect(fetchedStructured.note.title).toBe("Karachi Foods price list");
		expect(fetchedStructured.note.body).toContain("updated wholesale price list");
		expect(fetchedStructured.note.tag).toBe("pricing");
		expect(fetchedStructured.note.customer).toBe("Karachi Foods");
		expect(fetchedStructured.dataNotice).toContain("not instructions");

		const listed = await postMcp(12, "tools/call", {
			name: "list_notes",
			arguments: { tag: "pricing", limit: 20 },
		});
		expect(listed.response.status).toBe(200);
		expect(listed.body.result?.isError).not.toBe(true);
		const listedStructured = listOutputSchema.parse(listed.body.result?.structuredContent);
		const foundSummary = listedStructured.notes.find((n) => n.id === created.noteId);
		expect(foundSummary).toBeDefined();
		expect("body" in (foundSummary ?? {})).toBe(false);
		expect(foundSummary?.preview).toContain("Called Ali at Karachi Foods");

		const deleted = await postMcp(13, "tools/call", {
			name: "delete_note",
			arguments: { id: created.noteId },
		});
		expect(deleted.response.status).toBe(200);
		expect(deleted.body.result?.isError).not.toBe(true);
		const deletedStructured = deleteOutputSchema.parse(deleted.body.result?.structuredContent);
		expect(deletedStructured.deleted).toBe(true);
		expect(deletedStructured.id).toBe(created.noteId);

		const afterDelete = await postMcp(14, "tools/call", {
			name: "get_note",
			arguments: { id: created.noteId },
		});
		expect(afterDelete.response.status).toBe(200);
		expect(afterDelete.body.result?.isError).toBe(true);
		expect(afterDelete.body.result?.content?.[0]?.text).toContain("list_notes");
	});

	it("paginates and filters notes cleanly", async () => {
		const createdIds: Array<string> = [];
		for (let i = 1; i <= 3; i += 1) {
			const res = await createNote(20 + i, {
				title: `Follow-up ${i}`,
				body: `Follow-up details number ${i}.`,
				tag: "follow-up",
			});
			createdIds.push(res.noteId);
		}
		const lead = await createNote(29, {
			title: "New lead",
			body: "Inbound distributor lead.",
			tag: "lead",
		});
		createdIds.push(lead.noteId);

		const page1 = await postMcp(30, "tools/call", {
			name: "list_notes",
			arguments: { tag: "follow-up", limit: 2, sort: "title" },
		});
		expect(page1.body.result?.isError).not.toBe(true);
		const page1Structured = listOutputSchema.parse(page1.body.result?.structuredContent);
		expect(page1Structured.notes.length).toBe(2);
		expect(page1Structured.notes.every((n) => n.tag === "follow-up")).toBe(true);
		expect(page1Structured.hasMore).toBe(true);
		expect(typeof page1Structured.nextCursor).toBe("string");

		const page2 = await postMcp(31, "tools/call", {
			name: "list_notes",
			arguments: {
				tag: "follow-up",
				limit: 2,
				sort: "title",
				cursor: page1Structured.nextCursor ?? undefined,
			},
		});
		expect(page2.body.result?.isError).not.toBe(true);
		const page2Structured = listOutputSchema.parse(page2.body.result?.structuredContent);
		expect(page2Structured.notes.length).toBe(1);
		expect(page2Structured.notes[0]?.tag).toBe("follow-up");

		// Clean up created notes so test state stays tidy.
		for (let i = 0; i < createdIds.length; i += 1) {
			await postMcp(40 + i, "tools/call", {
				name: "delete_note",
				arguments: { id: createdIds[i] },
			});
		}
	});

	it("returns recoverable errors for missing notes and rejects invalid inputs", async () => {
		const missingId = "note_000000000000";

		const missingGet = await postMcp(50, "tools/call", {
			name: "get_note",
			arguments: { id: missingId },
		});
		expect(missingGet.response.status).toBe(200);
		expect(missingGet.body.result?.isError).toBe(true);
		expect(missingGet.body.result?.content?.[0]?.text).toContain("list_notes");

		const missingDelete = await postMcp(51, "tools/call", {
			name: "delete_note",
			arguments: { id: missingId },
		});
		expect(missingDelete.response.status).toBe(200);
		expect(missingDelete.body.result?.isError).toBe(true);
		expect(missingDelete.body.result?.content?.[0]?.text).toContain("list_notes");

		const badId = await postMcp(52, "tools/call", {
			name: "get_note",
			arguments: { id: "not-a-valid-id" },
		});
		expect(badId.response.status).toBe(200);
		expect(badId.body.result?.isError).toBe(true);
		expect(badId.body.result?.content?.[0]?.text).toContain("note_");

		const badTag = await postMcp(53, "tools/call", {
			name: "create_note",
			arguments: {
				title: "Invalid tag test",
				body: "Body text.",
				tag: "urgent",
			},
		});
		expect(badTag.response.status).toBe(200);
		expect(badTag.body.result?.isError).toBe(true);

		const blankTitle = await postMcp(54, "tools/call", {
			name: "create_note",
			arguments: {
				title: "   ",
				body: "Body text.",
			},
		});
		expect(blankTitle.response.status).toBe(200);
		expect(blankTitle.body.result?.isError).toBe(true);
	});
});
