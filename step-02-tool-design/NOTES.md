Live MCP URL: `https://learn-mcp-step-02.mohammad-tauqeer.workers.dev/mcp`

# Step 02 Notes: `learn-mcp-step-02`

A stateless remote MCP server on Cloudflare Workers exposing four well-designed notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) backed by Cloudflare Workers KV (`NOTES`).

## What changed from Step 01

- Replaced `greet` and `get_time` with a focused notes toolset (`list_notes`, `get_note`, `create_note`, `delete_note`).
- Bound Workers KV namespace `learn-mcp-step-02-notes` (`a3fdd614f47a418c99cfc48a5b32420e`) as `env.NOTES` instead of keeping state in Worker memory.
- Used Zod 4 schemas with tight limits and enums, `structuredContent` alongside short text summaries, and tool annotations (`readOnlyHint` on read tools, `destructiveHint` on `delete_note`).
- Returned clear, recoverable `{ isError: true }` messages instead of throwing when a note isn't found or input is invalid.
- Added a bad-tool comparison in `src/bad-tool-example.ts` and `tool-design-comparison.md`.

## Reflection

- **What I learned:** I learned how to design MCP tools that models select accurately by using clear names, tight Zod 4 schemas, `structuredContent` with text summaries, tool annotations (`readOnlyHint`, `destructiveHint`), and Cloudflare Workers KV (`NOTES`) for stateless shared storage.
- **What was hard and how I got past it:** Avoiding module-level state and returning recoverable errors instead of throwing took careful design. Binding a dedicated KV namespace (`learn-mcp-step-02-notes`), adding proper `Host`/`Mcp-Method`/`Mcp-Name` headers in tests, and verifying all 5 prompts in Claude and ChatGPT got everything passing.
- **What I will learn next on my own:** How to add MCP Resources and Prompts in Step 03.