import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			// Run `npx cf d1 create --name learn-mcp-step-05-auth`
			// and replace with `bindings.d1({ id: "<DATABASE_ID>" })` before deploying.
			AUTH_DB: bindings.d1({ id: "6adb2b74-01f0-4e85-867f-2f744ee5b565" }),
			// Local dev reads .dev.vars; production uses `npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-05`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Local dev reads .dev.vars; production uses `npx cf workers secrets update DATABASE_URL --worker learn-mcp-step-05`.
			DATABASE_URL: bindings.secret(),
			// Update this to your deployed Worker URL (or override locally via .dev.vars).
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.mohammad-tauqeer.workers.dev"),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
