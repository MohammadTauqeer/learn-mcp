Live MCP URL: `https://learn-mcp-step-04.mohammad-tauqeer.workers.dev/mcp`

# Step 04 Notes: `learn-mcp-step-04`

An OAuth-protected remote MCP server on Cloudflare Workers using Better Auth (`mcp()`, `cimd()`, `jwt()`, and `organization()` plugins), Cloudflare D1 (`AUTH_DB`) for auth data, and Workers KV (`NOTES`) scoped by `org:<orgId>:user:<userId>:note:<noteId>`.

## What I built
- Protected `/mcp` with `requireMcpAuth`, returning `401` with `WWW-Authenticate` discovery metadata when unauthenticated or invalid.
- Configured Better Auth with D1, auto-creating a personal company (`admin` role) on first sign-in.
- Scoped every note key by company and user ID from the verified token (never tool arguments).
- Added admin-only `list_company_members` returning a clear `403`-style error for members, resolving the role from D1 on every request.
- Verified in both Claude (`claude.png`) and ChatGPT (`chatgpt.png`).

## Reflection
- **What I learned:** How OAuth 2.1 discovery, Better Auth (`@better-auth/mcp`, `@better-auth/cimd`, `jwt`, `organization`), and D1 work together to protect an MCP server and isolate data per company and user.
- **What was hard and how I got past it:** Setting up secrets on a brand-new Worker (`cf deploy --secrets-file .dev.vars`) and fixing `BETTER_AUTH_URL` from `localhost:8787` to the live Workers URL so discovery metadata and OAuth redirects worked properly.
- **What I will learn next on my own:** Relational databases and normal forms with Neon in Step 05.