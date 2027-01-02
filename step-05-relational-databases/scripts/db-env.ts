import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Resolve DATABASE_URL from the process environment or local `.dev.vars` without ever printing it.
 */
export function loadDatabaseUrl(): string {
	const fromEnv = process.env.DATABASE_URL?.trim();
	if (fromEnv && !fromEnv.startsWith("replace-with-")) {
		return fromEnv;
	}

	const devVarsPath = path.resolve(process.cwd(), ".dev.vars");
	if (existsSync(devVarsPath)) {
		const raw = readFileSync(devVarsPath, "utf8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) {
				continue;
			}
			const eqIndex = trimmed.indexOf("=");
			if (eqIndex <= 0) {
				continue;
			}
			const key = trimmed.slice(0, eqIndex).trim();
			if (key !== "DATABASE_URL") {
				continue;
			}
			let value = trimmed.slice(eqIndex + 1).trim();
			if (
				(value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'"))
			) {
				value = value.slice(1, -1).trim();
			}
			if (value && !value.startsWith("replace-with-")) {
				return value;
			}
		}
	}

	throw new Error(
		"DATABASE_URL is missing or still a placeholder. Set it in .dev.vars (for local/dev branch runs) or export DATABASE_URL in your shell.",
	);
}

/**
 * Create a connected node-postgres Client with an error listener attached immediately.
 */
export async function connectScriptClient(): Promise<Client> {
	const connectionString = loadDatabaseUrl();
	const client = new Client({
		connectionString,
		connectionTimeoutMillis: 15_000,
	});
	client.on("error", (err: Error) => {
		console.error("Postgres client error:", err.message);
	});
	await client.connect();
	return client;
}
