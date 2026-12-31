import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-31",
		entrypoint,
		env: {
			// Run `npx cf kv namespaces create --title learn-mcp-step-03-notes`
			// and replace `bindings.kv()` with `bindings.kv({ id: "<NAMESPACE_ID>" })` before deploying.
			NOTES: bindings.kv({ id: "95acfcbb27ae49cfa8dcca786dad94e1" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
