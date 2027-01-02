import { Client } from "pg";

/**
 * Create a node-postgres `Client` for Neon Postgres with an error listener attached immediately.
 *
 * Without an `error` event listener, a dropped TCP/SSL connection emits an unhandled error event
 * and can crash the Worker request isolate.
 */
export function createDbClient(connectionString: string): Client {
	if (!connectionString || connectionString.trim().length === 0) {
		throw new Error("DATABASE_URL is not configured.");
	}

	const client = new Client({
		connectionString,
		connectionTimeoutMillis: 10_000,
	});

	client.on("error", (err) => {
		console.error("Postgres client error:", err.message);
	});

	return client;
}

/**
 * Connect to Neon Postgres for one operation and always close the client afterward.
 *
 * Step 5 connects directly with `pg.Client`; Step 6 puts Cloudflare Hyperdrive in front for
 * connection pooling and low-latency edge connections.
 */
export async function withDbClient<T>(
	connectionString: string,
	operation: (client: Client) => Promise<T>,
): Promise<T> {
	const client = createDbClient(connectionString);
	await client.connect();
	try {
		return await operation(client);
	} finally {
		await client.end().catch((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			console.error("Error closing Postgres client:", message);
		});
	}
}
