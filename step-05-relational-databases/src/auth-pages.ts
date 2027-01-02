const PAGE_HEADERS: Record<string, string> = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"x-content-type-options": "nosniff",
	"x-frame-options": "DENY",
	"referrer-policy": "no-referrer",
};

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function layout(title: string, body: string): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Stockroom MCP</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; background: #f8fafc; color: #0f172a; }
    main { max-width: 420px; margin: 64px auto; padding: 28px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 14px; color: #475569; line-height: 1.5; }
    label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; }
    input, select, button { width: 100%; box-sizing: border-box; font-size: 14px; padding: 10px 12px; border-radius: 8px; }
    input, select { border: 1px solid #cbd5e1; }
    button { margin-top: 16px; border: 0; background: #0f172a; color: #fff; font-weight: 600; cursor: pointer; }
    button.secondary { background: #e2e8f0; color: #0f172a; margin-top: 10px; }
    .err { color: #b91c1c; font-size: 13px; margin-top: 12px; min-height: 18px; }
    .links { margin-top: 16px; font-size: 13px; color: #475569; }
    .scope-list { background: #f1f5f9; padding: 10px 14px; border-radius: 8px; font-size: 13px; }
    code { font-family: ui-monospace, monospace; font-size: 12px; }
  </style>
</head>
<body>
  <main>${body}</main>
</body>
</html>`;
	return new Response(html, { status: 200, headers: PAGE_HEADERS });
}

export function renderSignInPage(url: URL): Response {
	const rawQuery = url.search.startsWith("?") ? url.search.slice(1) : "";
	const signUpHref = rawQuery ? `/sign-up?${escapeHtml(rawQuery)}` : "/sign-up";

	return layout(
		"Sign in",
		`<h1>Sign in to Stockroom MCP</h1>
<p>Sign in with your account to connect Claude or ChatGPT to your company's sales data.</p>
<form id="signin-form">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required />
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required />
  <button type="submit">Sign in</button>
  <div id="error" class="err" role="alert"></div>
</form>
<div class="links">New here? <a href="${signUpHref}">Create an account</a> (creates your personal company automatically).</div>
<script>
const oauthQuery = window.location.search.startsWith("?") ? window.location.search.slice(1) : "";
document.getElementById("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById("error");
  errorEl.textContent = "";
  const body = {
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  };
  if (oauthQuery) body.oauth_query = oauthQuery;
  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    errorEl.textContent = data.message || "Sign-in failed. Check your email and password.";
    return;
  }
  if (data.url) {
    window.location.assign(data.url);
    return;
  }
  window.location.assign(oauthQuery ? "/api/auth/oauth2/authorize?" + oauthQuery : "/");
});
</script>`,
	);
}

export function renderSignUpPage(url: URL): Response {
	const rawQuery = url.search.startsWith("?") ? url.search.slice(1) : "";
	const signInHref = rawQuery ? `/sign-in?${escapeHtml(rawQuery)}` : "/sign-in";

	return layout(
		"Create account",
		`<h1>Create your Stockroom account</h1>
<p>First sign-up automatically creates a personal company with you as its admin.</p>
<form id="signup-form">
  <label for="name">Name</label>
  <input id="name" name="name" type="text" autocomplete="name" required />
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required />
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required />
  <button type="submit">Create account</button>
  <div id="error" class="err" role="alert"></div>
</form>
<div class="links">Already have an account? <a href="${signInHref}">Sign in</a>.</div>
<script>
const oauthQuery = window.location.search.startsWith("?") ? window.location.search.slice(1) : "";
document.getElementById("signup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const errorEl = document.getElementById("error");
  errorEl.textContent = "";
  const body = {
    name: document.getElementById("name").value,
    email: document.getElementById("email").value,
    password: document.getElementById("password").value,
  };
  if (oauthQuery) body.oauth_query = oauthQuery;
  const res = await fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    errorEl.textContent = data.message || "Could not create account.";
    return;
  }
  if (data.url) {
    window.location.assign(data.url);
    return;
  }
  window.location.assign(oauthQuery ? "/sign-in?" + oauthQuery : "/sign-in");
});
</script>`,
	);
}

export function renderSelectOrgPage(): Response {
	return layout(
		"Choose company",
		`<h1>Choose a company</h1>
<p>Select which company this connector token will be scoped to.</p>
<form id="org-form">
  <label for="org-select">Company</label>
  <select id="org-select" required></select>
  <button type="submit">Continue</button>
  <div id="error" class="err" role="alert"></div>
</form>
<script>
const oauthQuery = window.location.search.startsWith("?") ? window.location.search.slice(1) : "";
const selectEl = document.getElementById("org-select");
const errorEl = document.getElementById("error");
(async () => {
  const res = await fetch("/api/auth/organization/list");
  if (!res.ok) {
    errorEl.textContent = "Please sign in first.";
    return;
  }
  const orgs = await res.json();
  if (!Array.isArray(orgs) || orgs.length === 0) {
    errorEl.textContent = "No companies found for this account.";
    return;
  }
  for (const org of orgs) {
    const opt = document.createElement("option");
    opt.value = org.id;
    opt.textContent = org.name;
    selectEl.appendChild(opt);
  }
})();
document.getElementById("org-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  errorEl.textContent = "";
  const setRes = await fetch("/api/auth/organization/set-active", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId: selectEl.value }),
  });
  if (!setRes.ok) {
    errorEl.textContent = "Could not select that company.";
    return;
  }
  const contRes = await fetch("/api/auth/oauth2/continue", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
  });
  const data = await contRes.json().catch(() => ({}));
  if (!contRes.ok || !data.url) {
    errorEl.textContent = data.message || "Could not continue authorization.";
    return;
  }
  window.location.assign(data.url);
});
</script>`,
	);
}

export function renderConsentPage(url: URL): Response {
	const clientId = url.searchParams.get("client_id") ?? "Unknown client";
	const scopes = (url.searchParams.get("scope") ?? "")
		.split(/\s+/)
		.filter(Boolean);

	const scopeMarkup =
		scopes.length > 0
			? scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join("")
			: "<li>Read your Stockroom sales schema and reports</li>";

	return layout(
		"Authorize client",
		`<h1>Authorize connection</h1>
<p>Client <code>${escapeHtml(clientId)}</code> is requesting access to your Stockroom company sales data.</p>
<ul class="scope-list">${scopeMarkup}</ul>
<button id="allow-btn" type="button">Allow</button>
<button id="deny-btn" class="secondary" type="button">Deny</button>
<div id="error" class="err" role="alert"></div>
<script>
const oauthQuery = window.location.search.startsWith("?") ? window.location.search.slice(1) : "";
async function submitConsent(accept) {
  const errorEl = document.getElementById("error");
  errorEl.textContent = "";
  const res = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accept, oauth_query: oauthQuery }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) {
    errorEl.textContent = data.message || "Could not record consent. Please try again.";
    return;
  }
  window.location.assign(data.url);
}
document.getElementById("allow-btn").addEventListener("click", () => submitConsent(true));
document.getElementById("deny-btn").addEventListener("click", () => submitConsent(false));
</script>`,
	);
}
