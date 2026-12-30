import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "0.1.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet a user",
			description:
				"Return a friendly greeting for the given name. Use this when the user asks to greet someone by name. Do not use it to check the current time; use get_time for that.",
			inputSchema: z.object({
				name: z.string().trim().min(1).describe("The name of the person to greet."),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			},
		},
		async ({ name }) => ({
			content: [
				{
					type: "text",
					text: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
				},
			],
		}),
	);

	server.registerTool(
		"get_time",
		{
			title: "Get current time",
			description:
				"Return the current date and time in the requested IANA timezone (defaults to UTC). Use this when the user asks what time or date it is. Do not use it for greetings; use greet for that.",
			inputSchema: z.object({
				timezone: z
					.string()
					.trim()
					.min(1)
					.optional()
					.describe(
						"Optional IANA timezone name (for example, 'UTC', 'Asia/Karachi', or 'America/New_York'). Defaults to 'UTC'.",
					),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			},
		},
		async ({ timezone }) => {
			const tz = timezone ?? "UTC";
			const now = new Date();
			let formatted: string;
			try {
				formatted = new Intl.DateTimeFormat("en-US", {
					timeZone: tz,
					dateStyle: "full",
					timeStyle: "long",
				}).format(now);
			} catch {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Invalid timezone "${tz}". Provide a valid IANA timezone name such as "UTC", "Asia/Karachi", or "America/New_York".`,
						},
					],
				};
			}

			return {
				content: [
					{
						type: "text",
						text: `Current time in ${tz}: ${formatted} (${now.toISOString()})`,
					},
				],
			};
		},
	);

	return server;
}

const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
