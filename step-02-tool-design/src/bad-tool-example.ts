import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * TEACHING EXAMPLE ONLY — intentionally NOT registered on the real server in src/index.ts.
 *
 * This file demonstrates common MCP tool anti-patterns so you can compare it
 * side-by-side with the well-designed `create_note` / `list_notes` / `get_note` / `delete_note`
 * tools in `src/index.ts` (see `../tool-design-comparison.md`).
 *
 * Anti-patterns included here:
 * 1. Vague name (`do_item`) that does not match words users type.
 * 2. Missing description (the model has to guess what the tool does and when to call it).
 * 3. Combines reads, writes, and deletes behind one free-text `mode` string.
 * 4. Loose, undocumented schema (`z.string()`, `z.record(...)` instead of tight limits/enums).
 * 5. No `outputSchema` and no `structuredContent`.
 * 6. No tool annotations (`readOnlyHint`, `destructiveHint`, etc.), so hosts must assume the worst.
 * 7. Throws opaque errors instead of returning recoverable `isError: true` guidance.
 * 8. Keeps data in a module-level `Map` that disappears across Worker copies.
 */
const badInMemoryStore = new Map<string, object>();

export function registerBadToolExample(server: McpServer): void {
	server.registerTool(
		"do_item",
		{
			// No title, no description, no annotations, no outputSchema.
			inputSchema: z.object({
				mode: z.string(),
				id: z.string().optional(),
				data: z.record(z.string(), z.unknown()).optional(),
			}),
		},
		async ({ mode, id, data }) => {
			if (mode === "del") {
				if (!id || !badInMemoryStore.has(id)) {
					throw new Error("ERR_404");
				}
				badInMemoryStore.delete(id);
				return { content: [{ type: "text", text: "ok" }] };
			}

			if (mode === "add") {
				const newId = String(Date.now());
				badInMemoryStore.set(newId, data ?? {});
				return { content: [{ type: "text", text: "ok" }] };
			}

			if (mode === "all") {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(Object.fromEntries(badInMemoryStore)),
						},
					],
				};
			}

			throw new Error("BAD_MODE");
		},
	);
}
