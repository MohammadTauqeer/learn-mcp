import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			// Run `npx cf kv namespaces create --title learn-mcp-step-02-notes`
			// and pass `{ id: "<NAMESPACE_ID>" }` here before deploying.
			NOTES: bindings.kv({ id: "a3fdd614f47a418c99cfc48a5b32420e" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
