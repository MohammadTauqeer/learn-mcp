import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isIpv4NonPublic(host: string): boolean {
	const parts = host.split(".");
	if (parts.length !== 4) {
		return false;
	}
	const octets = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
	if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return false;
	}
	const [a = 0, b = 0] = octets;
	// Reject RFC 6890 special-use, loopback, private, link-local, and metadata IPv4 ranges.
	if (a === 0 || a === 10 || a === 127) {
		return true;
	}
	if (a === 100 && b >= 64 && b <= 127) {
		return true;
	}
	if (a === 169 && b === 254) {
		return true;
	}
	if (a === 172 && b >= 16 && b <= 31) {
		return true;
	}
	if (a === 192 && b === 168) {
		return true;
	}
	if (a === 192 && b === 0) {
		return true;
	}
	if (a === 198 && (b === 18 || b === 19)) {
		return true;
	}
	if (a >= 224) {
		return true;
	}
	return false;
}

function isIpv6NonPublic(host: string): boolean {
	const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (!normalized.includes(":")) {
		return false;
	}
	// Loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8).
	if (
		normalized === "::1" ||
		normalized === "::" ||
		normalized.startsWith("fc") ||
		normalized.startsWith("fd") ||
		normalized.startsWith("fe8") ||
		normalized.startsWith("fe9") ||
		normalized.startsWith("fea") ||
		normalized.startsWith("feb") ||
		normalized.startsWith("ff")
	) {
		return true;
	}
	// Reject IPv4-mapped IPv6 literals pointing at non-public IPv4 addresses.
	const mappedPrefix = "::ffff:";
	if (normalized.startsWith(mappedPrefix)) {
		const tail = normalized.slice(mappedPrefix.length);
		if (tail.includes(".")) {
			return isIpv4NonPublic(tail);
		}
		return true;
	}
	return false;
}

function assertSafeCimdUrl(input: RequestInfo | URL): URL {
	const raw =
		typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error("CIMD metadata URL must be a valid absolute URL.");
	}

	if (url.protocol !== "https:") {
		throw new Error("CIMD metadata URL must use HTTPS.");
	}
	if (url.username || url.password) {
		throw new Error("CIMD metadata URL must not contain credentials.");
	}
	if (url.hash) {
		throw new Error("CIMD metadata URL must not contain a fragment.");
	}

	const host = url.hostname.toLowerCase();
	if (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		isIpv4NonPublic(host) ||
		isIpv6NonPublic(host)
	) {
		throw new Error(`CIMD metadata URL host "${host}" is not allowed.`);
	}

	return url;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Create a Workers-safe CIMD metadata fetcher.
 *
 * Cloudflare Workers cannot pin DNS answers onto raw sockets like `@better-auth/cimd/node`,
 * so we validate the HTTPS URL and host, force `redirect: "manual"`, refuse all redirect
 * responses (301, 302, 303, 307, 308), and let `304 Not Modified` pass through so Better
 * Auth's conditional `If-None-Match` revalidation works.
 */
export function createCimdFetcher(fetchImpl: FetchLike = fetch): ClientMetadataResourceFetch {
	return async (input, init) => {
		const safeUrl = assertSafeCimdUrl(input);
		const response = await fetchImpl(safeUrl, {
			...init,
			redirect: "manual",
		});

		if (response.redirected || REDIRECT_STATUSES.has(response.status)) {
			await response.body?.cancel().catch(() => {});
			throw new Error(
				`CIMD metadata fetch refused redirect response (HTTP ${response.status}).`,
			);
		}

		// Explicitly allow 304 Not Modified so @better-auth/cimd can reuse its cached document.
		if (response.status === 304) {
			return response;
		}

		return response;
	};
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = createCimdFetcher();
