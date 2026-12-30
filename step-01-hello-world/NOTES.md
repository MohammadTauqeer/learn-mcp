Live MCP URL: `https://learn-mcp-step-01.mohammad-tauqeer.workers.dev/mcp`

# Step 01 Notes: `learn-mcp-step-01`

A minimal, stateless remote MCP server on Cloudflare Workers using `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`), exposing `/mcp` with two tools: `greet` and `get_time`.

## Run locally

```powershell
cd step-01-hello-world
npm run dev
```

This starts `cf dev` locally with the MCP endpoint at `http://localhost:8787/mcp` (check the port `cf dev` prints).

To inspect it with the MCP Inspector:

```powershell
# Interactive UI
npx @modelcontextprotocol/inspector

# Or CLI smoke checks
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/list
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name greet --tool-arg name=Stockroom
npx @modelcontextprotocol/inspector --cli http://localhost:8787/mcp --transport http --method tools/call --tool-name get_time --tool-arg timezone=Asia/Karachi
```

## Type-check, build, and test

```powershell
npm run typecheck   # runs cf workers types && tsc (TypeScript 7, noEmit)
npm test            # runs Vitest in the Workers runtime (@cloudflare/vitest-plugin)
npm run build       # builds with cf build (Vite plugin)
```

> **Windows runtime prerequisite:** On this machine, `workerd 2026-12-17` crashed with access violation `0xc0000005` during `cf workers types` and `cf build` because the installed Microsoft Visual C++ Redistributable (x64) is `v14.29.30139.00`. Update it before re-running `typecheck`, `test`, `build`, or `dev`:
> `winget install --id Microsoft.VCRedist.2015+.x64 -e` (or download from https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist).

## Deploy (when ready)

```powershell
npx cf auth login   # approve in browser
npx cf deploy       # deploys learn-mcp-step-01 to *.workers.dev
```

Note: `cloudflare.config.ts` keeps the `cf init` default observability config (logs, Issues, and traces at 5% sampling), which may incur usage charges.

## Why the factory must run per request

`mcpHandler` is created once at module level because it holds no request data. Its `createServer` factory builds a fresh `McpServer` and registers tools for every incoming request. If a single `McpServer` were created at module level instead, concurrent requests inside the same Worker isolate would share that instance and its transport/request state, risking cross-request errors or leaked responses.

## Reflection

- **What I learned:** I learned how to build, test, and deploy a minimal stateless remote MCP server on Cloudflare Workers using `createMcpHandler` and MCP SDK v2, and how to connect it to Claude and ChatGPT to call the `greet` and `get_time` tools.
- **What was hard and how I got past it:** On Windows, `workerd` crashed due to an outdated Visual C++ Redistributable (`v14.29`), and Vitest requests failed with `403`/`400` errors. Updating VC++ Redistributable via `winget` fixed the crash, and adding the required `Host`, `Mcp-Method`, and `Mcp-Name` headers in `test/index.test.ts` made all 5 tests pass.
- **What I will learn next on my own:** How to add authentication, more complex tools, and deeper MCP features in Step 02.
