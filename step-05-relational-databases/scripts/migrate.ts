import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { connectScriptClient } from "./db-env.ts";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "db", "migrations");
const MIGRATION_FILE_PATTERN = /^\d+_.+\.sql$/;

function sha256(content: string): string {
	return createHash("sha256").update(content, "utf8").digest("hex");
}

async function main(): Promise<void> {
	const files = readdirSync(MIGRATIONS_DIR)
		.filter((name) => MIGRATION_FILE_PATTERN.test(name))
		.sort((a, b) => a.localeCompare(b));

	if (files.length === 0) {
		console.log("No numbered SQL migrations found in db/migrations/.");
		return;
	}

	const client = await connectScriptClient();
	try {
		await client.query(`
			CREATE TABLE IF NOT EXISTS public.schema_migrations (
				filename TEXT PRIMARY KEY,
				checksum TEXT NOT NULL,
				applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`);

		const appliedResult = await client.query<{ filename: string; checksum: string }>(
			"SELECT filename, checksum FROM public.schema_migrations ORDER BY filename ASC",
		);
		const appliedMap = new Map(appliedResult.rows.map((row) => [row.filename, row.checksum]));

		let appliedCount = 0;
		for (const filename of files) {
			const fullPath = path.join(MIGRATIONS_DIR, filename);
			const sql = readFileSync(fullPath, "utf8");
			const checksum = sha256(sql);
			const existingChecksum = appliedMap.get(filename);

			if (existingChecksum !== undefined) {
				if (existingChecksum !== checksum) {
					throw new Error(
						`Migration "${filename}" was already applied with a different checksum. Never edit an applied migration; add a new numbered migration instead.`,
					);
				}
				console.log(`skip  ${filename} (already applied)`);
				continue;
			}

			console.log(`apply ${filename}...`);
			await client.query("BEGIN");
			try {
				await client.query(sql);
				await client.query(
					"INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)",
					[filename, checksum],
				);
				await client.query("COMMIT");
				appliedCount += 1;
				console.log(`done  ${filename}`);
			} catch (error) {
				await client.query("ROLLBACK").catch(() => undefined);
				throw error;
			}
		}

		console.log(
			appliedCount === 0
				? "Database is already up to date."
				: `Applied ${appliedCount} migration${appliedCount === 1 ? "" : "s"}.`,
		);
	} finally {
		await client.end().catch((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			console.error("Error closing Postgres client:", message);
		});
	}
}

main().catch((error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`Migration failed: ${message}`);
	process.exitCode = 1;
});
