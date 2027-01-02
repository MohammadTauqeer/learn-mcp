import { builtinModules } from "node:module";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

const nodeBuiltins = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)];

export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
	test: {
		deps: {
			optimizer: {
				ssr: {
					enabled: true,
					include: ["pg"],
					rolldownOptions: {
						external: nodeBuiltins,
					},
				},
			},
		},
	},
});
