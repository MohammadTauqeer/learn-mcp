import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			// Run `npx cf kv namespaces create --title learn-mcp-step-04-notes`
			// and replace `bindings.kv()` with `bindings.kv({ id: "<NAMESPACE_ID>" })` before deploying.
			NOTES: bindings.kv({ id: "e4a2fd25479947c084ead7ea82dca813" }),
			// Run `npx cf d1 create learn-mcp-step-04-auth`
			// and replace `bindings.d1()` with `bindings.d1({ id: "<DATABASE_ID>" })` before deploying.
			AUTH_DB: bindings.d1({ id: "aa375c6a-68dc-46cb-9046-eb612394d658" }),
			// Local dev reads .dev.vars; production uses `npx cf workers secrets update BETTER_AUTH_SECRET`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Update this to your deployed Worker URL (e.g. https://learn-mcp-step-04.<subdomain>.workers.dev)
			// or override locally via .dev.vars.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.mohammad-tauqeer.workers.dev"),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
