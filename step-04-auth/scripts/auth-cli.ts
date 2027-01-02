import { DatabaseSync } from "node:sqlite";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "../src/cimd-fetch.ts";

/**
 * Node-only Better Auth config used strictly by `npx auth generate --config scripts/auth-cli.ts`
 * so the CLI can emit D1-compatible SQLite DDL without loading `cloudflare:workers`.
 * Keep its plugins identical to `createAuth` in `src/auth.ts`.
 */
export const auth = betterAuth({
	baseURL: "http://localhost:8787",
	secret: "cli-schema-generation-placeholder-secret-32chars",
	database: new DatabaseSync(":memory:"),
	disabledPaths: ["/token"],
	emailAndPassword: {
		enabled: true,
	},
	plugins: [
		jwt({
			disableSettingJwtHeader: true,
		}),
		organization({
			creatorRole: "admin",
			allowUserToCreateOrganization: true,
		}),
		mcp({
			loginPage: "/sign-in",
			consentPage: "/consent",
			resource: "http://localhost:8787/mcp",
			scopes: ["openid", "profile", "email", "offline_access", "notes:read", "notes:write"],
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
		}),
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
	],
});
