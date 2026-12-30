import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: {
		tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
		content?: Array<{ type: string; text?: string }>;
		isError?: boolean;
	};
	error?: { code: number; message: string };
}

async function postMcp(
	id: number,
	method: string,
	params: Record<string, unknown> = {},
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
	let body: JsonRpcResponse;
	if (contentType.includes("text/event-stream")) {
		const raw = await response.text();
		const dataLine = raw
			.split("\n")
			.find((line) => line.startsWith("data: "));
		if (!dataLine) {
			throw new Error(`No SSE data line in response: ${raw}`);
		}
		body = JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
	} else {
		body = (await response.json()) as JsonRpcResponse;
	}

	return { response, body };
}

describe("learn-mcp-step-01 stateless MCP server", () => {
	it("returns 404 for routes other than /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/other");
		expect(response.status).toBe(404);
	});

	it("lists the greet and get_time tools without creating a session", async () => {
		const { response, body } = await postMcp(1, "tools/list");
		expect(response.status).toBe(200);
		expect(response.headers.get("mcp-session-id")).toBeNull();
		expect(body.error).toBeUndefined();

		const toolNames = body.result?.tools?.map((tool) => tool.name).sort();
		expect(toolNames).toEqual(["get_time", "greet"]);
	});

	it("handles 20 concurrent greet calls without mixing names", async () => {
		const names = Array.from(
			{ length: 20 },
			(_, index) => `Learner-${String(index + 1).padStart(2, "0")}`,
		);

		const results = await Promise.all(
			names.map((name, index) =>
				postMcp(index + 100, "tools/call", {
					name: "greet",
					arguments: { name },
				}),
			),
		);

		results.forEach(({ response, body }, index) => {
			const expectedName = names[index];
			expect(response.status).toBe(200);
			expect(response.headers.get("mcp-session-id")).toBeNull();
			expect(body.error).toBeUndefined();
			expect(body.id).toBe(index + 100);
			expect(body.result?.isError).not.toBe(true);

			const text = body.result?.content?.[0]?.text ?? "";
			expect(text).toContain(expectedName);

			for (const otherName of names) {
				if (otherName !== expectedName) {
					expect(text).not.toContain(otherName);
				}
			}
		});
	});

	it("returns the current time in UTC and in a requested IANA timezone", async () => {
		const utc = await postMcp(2, "tools/call", {
			name: "get_time",
			arguments: {},
		});
		expect(utc.response.status).toBe(200);
		expect(utc.body.result?.isError).not.toBe(true);
		expect(utc.body.result?.content?.[0]?.text).toContain("Current time in UTC:");

		const karachi = await postMcp(3, "tools/call", {
			name: "get_time",
			arguments: { timezone: "Asia/Karachi" },
		});
		expect(karachi.response.status).toBe(200);
		expect(karachi.body.result?.isError).not.toBe(true);
		expect(karachi.body.result?.content?.[0]?.text).toContain(
			"Current time in Asia/Karachi:",
		);
	});

	it("returns an MCP tool error for an invalid timezone", async () => {
		const { response, body } = await postMcp(4, "tools/call", {
			name: "get_time",
			arguments: { timezone: "Mars/Olympus_Mons" },
		});
		expect(response.status).toBe(200);
		expect(body.result?.isError).toBe(true);
		expect(body.result?.content?.[0]?.text).toContain("Invalid timezone");
	});
});
