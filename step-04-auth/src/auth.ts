import { cimd } from "@better-auth/cimd";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import type { JWTPayload } from "jose";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";

export const COMPANY_ROLES = ["member", "admin"] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

export const MCP_SCOPES = [
	"openid",
	"profile",
	"email",
	"offline_access",
	"notes:read",
	"notes:write",
] as const;

export interface VerifiedMcpIdentity {
	userId: string;
	orgId: string;
	role: CompanyRole;
}

export interface CompanyMemberRecord {
	userId: string;
	name: string;
	email: string;
	role: CompanyRole;
	createdAt: string;
}

function buildPersonalCompanySlug(userId: string): string {
	const safeId = userId.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "");
	return `personal-${safeId || crypto.randomUUID().slice(0, 8)}`;
}

async function findFirstMembership(
	db: D1Database,
	userId: string,
): Promise<{ organizationId: string; role: string } | null> {
	const row = await db
		.prepare(
			"SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
		)
		.bind(userId)
		.first<{ organizationId: string; role: string }>();
	return row ?? null;
}

async function ensurePersonalCompany(
	db: D1Database,
	user: { id: string; name?: string | null; email?: string | null },
): Promise<string> {
	const existing = await findFirstMembership(db, user.id);
	if (existing) {
		return existing.organizationId;
	}

	const orgId = crypto.randomUUID();
	const memberId = crypto.randomUUID();
	const fallbackLabel = user.email?.split("@")[0] || "Personal";
	const companyName = `${user.name?.trim() || fallbackLabel}'s Company`;
	const slug = buildPersonalCompanySlug(user.id);
	const now = new Date().toISOString();

	// Batch both inserts so a user never ends up with an empty company or no membership.
	await db.batch([
		db
			.prepare(
				"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
			)
			.bind(orgId, companyName, slug, now),
		db
			.prepare(
				"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(memberId, orgId, user.id, "admin", now),
	]);

	return orgId;
}

async function isMemberOfOrganization(
	db: D1Database,
	userId: string,
	organizationId: string,
): Promise<boolean> {
	const row = await db
		.prepare(
			"SELECT 1 AS found FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
		)
		.bind(organizationId, userId)
		.first<{ found: number }>();
	return row !== null;
}

export function getAuthBaseUrl(env: Env): string {
	return env.BETTER_AUTH_URL.replace(/\/+$/, "");
}

export function getMcpResourceUrl(env: Env): string {
	return `${getAuthBaseUrl(env)}/mcp`;
}

/**
 * Create a Better Auth instance backed by Cloudflare D1 (`AUTH_DB`).
 *
 * Uses `@better-auth/mcp` (`mcp()` is the OAuth 2.1 server — do NOT add `oauthProvider()`),
 * `@better-auth/cimd` (preferred by MCP 2026-07-28), `jwt()` (for stable JWKS signing keys),
 * and `organization()` (`member` and `admin` roles, with a personal company on first sign-in).
 * Dynamic Client Registration stays enabled only as the spec-allowed fallback for older clients.
 */
export function createAuth(env: Env) {
	const baseURL = getAuthBaseUrl(env);
	const resource = getMcpResourceUrl(env);

	return betterAuth({
		baseURL,
		secret: env.BETTER_AUTH_SECRET,
		database: env.AUTH_DB,
		// Prevent minting non-OAuth session JWTs outside /oauth2/token.
		disabledPaths: ["/token"],
		emailAndPassword: {
			enabled: true,
		},
		databaseHooks: {
			user: {
				create: {
					after: async (user) => {
						await ensurePersonalCompany(env.AUTH_DB, user);
					},
				},
			},
			session: {
				create: {
					before: async (session) => {
						const currentActive =
							typeof session.activeOrganizationId === "string"
								? session.activeOrganizationId
								: null;
						if (
							currentActive &&
							(await isMemberOfOrganization(env.AUTH_DB, session.userId, currentActive))
						) {
							return { data: session };
						}
						const membership = await findFirstMembership(env.AUTH_DB, session.userId);
						if (membership) {
							return {
								data: {
									...session,
									activeOrganizationId: membership.organizationId,
								},
							};
						}
						// Sign-up creates the session inside the same flow as user creation, so if the
						// user.create.after hook hasn't finished yet, ensure the personal company now.
						const userRow = await env.AUTH_DB.prepare(
							"SELECT id, name, email FROM user WHERE id = ? LIMIT 1",
						)
							.bind(session.userId)
							.first<{ id: string; name: string | null; email: string | null }>();
						if (!userRow) {
							return { data: session };
						}
						const personalOrgId = await ensurePersonalCompany(env.AUTH_DB, userRow);
						return {
							data: {
								...session,
								activeOrganizationId: personalOrgId,
							},
						};
					},
				},
			},
		},
		plugins: [
			jwt({
				// Access tokens are issued by mcp()/oauthProvider(), not Better Auth's session header.
				disableSettingJwtHeader: true,
			}),
			organization({
				// Every personal or newly created company starts with the creator as "admin".
				creatorRole: "admin",
				allowUserToCreateOrganization: true,
			}),
			mcp({
				loginPage: "/sign-in",
				consentPage: "/consent",
				resource,
				scopes: [...MCP_SCOPES],
				// Keep DCR enabled only as the fallback the 2026-07-28 spec still allows.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				postLogin: {
					page: "/select-org",
					consentReferenceId: async ({ user, session }) => {
						const activeOrgId =
							typeof session.activeOrganizationId === "string"
								? session.activeOrganizationId
								: "";
						if (activeOrgId && (await isMemberOfOrganization(env.AUTH_DB, user.id, activeOrgId))) {
							return activeOrgId;
						}
						throw new Error("A valid company membership must be selected before granting access.");
					},
					shouldRedirect: async ({ user, session }) => {
						const activeOrgId =
							typeof session.activeOrganizationId === "string"
								? session.activeOrganizationId
								: "";
						if (!activeOrgId) {
							return true;
						}
						const stillMember = await isMemberOfOrganization(env.AUTH_DB, user.id, activeOrgId);
						return !stillMember;
					},
				},
				customAccessTokenClaims: async ({ user, referenceId }) => {
					if (!user || !referenceId) {
						return {};
					}
					// Bind the verified company chosen during authorization into the signed JWT.
					// Role is intentionally looked up live from D1 on every tool request instead of frozen here.
					return { org_id: referenceId };
				},
			}),
			cimd({
				fetchClientMetadataResource,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	});
}

export function createProtectedMcpHandler(
	env: Env,
	handler: (request: Request, claims: JWTPayload) => Promise<Response>,
): (request: Request) => Promise<Response> {
	const auth = createAuth(env);
	return requireMcpAuth(auth, handler, {
		resource: getMcpResourceUrl(env),
	});
}

/**
 * Turn verified JWT claims into a trusted `{ userId, orgId, role }`.
 *
 * `userId` (`sub`) and `orgId` (`org_id`) come solely from the verified token — never from tool
 * arguments. `role` is re-read from D1's `member` table on every request so removal or demotion
 * takes effect immediately on the next call.
 */
export async function resolveVerifiedIdentity(
	db: D1Database,
	claims: JWTPayload,
): Promise<VerifiedMcpIdentity | null> {
	const userId = typeof claims.sub === "string" && claims.sub.length > 0 ? claims.sub : null;
	const orgId =
		typeof claims.org_id === "string" && claims.org_id.length > 0 ? claims.org_id : null;

	if (!userId || !orgId) {
		return null;
	}

	const row = await db
		.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1")
		.bind(orgId, userId)
		.first<{ role: string }>();

	if (!row) {
		return null;
	}

	const normalizedRole: CompanyRole | null =
		row.role === "admin" || row.role === "member" ? row.role : null;
	if (!normalizedRole) {
		return null;
	}

	return {
		userId,
		orgId,
		role: normalizedRole,
	};
}

/**
 * List members belonging to one company (strictly filtered by `organizationId`).
 */
export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
): Promise<Array<CompanyMemberRecord>> {
	const { results } = await db
		.prepare(
			`SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS createdAt
			 FROM member m
			 INNER JOIN user u ON u.id = m.userId
			 WHERE m.organizationId = ?
			 ORDER BY m.createdAt ASC`,
		)
		.bind(orgId)
		.all<{
			userId: string;
			name: string;
			email: string;
			role: string;
			createdAt: number | string;
		}>();

	return results.map((row) => ({
		userId: row.userId,
		name: row.name,
		email: row.email,
		role: row.role === "admin" ? "admin" : "member",
		createdAt:
			typeof row.createdAt === "number"
				? new Date(row.createdAt).toISOString()
				: String(row.createdAt),
	}));
}
