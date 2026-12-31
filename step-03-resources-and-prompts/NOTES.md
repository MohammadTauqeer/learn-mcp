Live MCP URL: `https://learn-mcp-step-03.mohammad-tauqeer.workers.dev/mcp`

## How Claude and ChatGPT show resources and prompts today

- **Claude Desktop / claude.ai:** Surfaces the `summarize_notes` prompt in the `+ → Plugins` menu as `Summarize account notes` and attaches its full template text (`summarize_notes_text`), which the model then executes using the notes tools.
- **ChatGPT:** Connects to the server and runs the notes tools (`create_note`, `list_notes`, `get_note`, `delete_note`) cleanly, but does not currently surface MCP `resources` (`note://{id}`) in the `+` attach menu or MCP `prompts` (`summarize_notes`) in the `/` slash menu. Keeping the tool path ensures the data remains reachable in both clients.

# Step 03 Notes: `learn-mcp-step-03`

A stateless remote MCP server on Cloudflare Workers keeping the four Workers KV-backed notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`), now also publishing every note as a `note://{id}` resource with list-changed notifications and offering one prompt (`summarize_notes`).

## What changed from Step 02

- Copied Step 02's source and config into `step-03-resources-and-prompts/`, renamed the Worker and server to `learn-mcp-step-03` (version `0.3.0`), and left `NOTES: bindings.kv({ id: "95acfcbb27ae49cfa8dcca786dad94e1" }),` ready for Step 03's own namespace ID (`learn-mcp-step-03-notes`).
- Advertised `resources: { listChanged: true }` on `McpServer` and registered a `note://{id}` `ResourceTemplate` with `resources/list`, `resources/templates/list`, and `resources/read`.
- Returned note text wrapped with an explicit untrusted-data notice (`DATA_NOTICE`) from `resources/read`, and threw `ResourceNotFoundError` for invalid IDs or missing notes.
- Called `mcpHandler.notify.resourcesChanged()` after `create_note` writes to KV and after `delete_note` removes a key from KV.
- Added one prompt, `summarize_notes`, with an optional `tag` argument whose returned message instructs the model to gather notes with `list_notes`, `get_note`, and `note://{id}` resources while treating note content as data rather than instructions.
- Updated `test/index.test.ts` to cover `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`, `server/discover`, and `subscriptions/listen` with proper `Host`, `Mcp-Method`, and `Mcp-Name` headers.

## MCP Primitives Design Notes

### (a) The three MCP primitives and who controls each

| Primitive    | What it is                                                                          | Who controls it                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Tool**     | A callable action with typed inputs/outputs and optional side effects.              | **Model-controlled** — the model decides when to call it and picks the arguments based on the conversation.           |
| **Resource** | Read-only data identified by a URI (or URI template) returned via `resources/read`. | **Application/user-controlled** — the host app or user chooses which resources to attach as context.                  |
| **Prompt**   | A named message template with optional string arguments returned via `prompts/get`. | **User-controlled** — a person picks it (for example from a slash menu) to start a task with ready-made instructions. |

### (b) Why MCP prompts are rarely used today vs. skills over MCP (step 10)

Prompts remain in the MCP 2026-07-28 spec and are not deprecated, so `summarize_notes` works fine here as a small example. In practice, however, very few production servers rely on prompts today because:

- **Who picks it:** Prompts require the **user** to know a prompt exists and manually pick it from a client menu before typing their request. A **skill over MCP** (step 10, served as `skill://` resources) is discovered and loaded by the **model** when the user's intent matches the task.
- **When it loads:** A prompt injects its template text only when explicitly selected at the start of a turn. A skill stays out of the context window until needed, then loads its instructions on demand via `resources/read`.
- **Cross-client support:** Clients surface prompts inconsistently (some show slash menus, others hide or ignore them). Skills travel on top of standard resources and tools, so the model can use the reusable procedure more reliably across Claude, ChatGPT, and other hosts.

### (c) Each feature of this server: tool, resource, or prompt — and why

| Feature                                                                        | Primitive                        | Why it belongs here                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_notes`                                                                   | **Tool**                         | Accepts model-chosen filter, sort, limit, and cursor parameters to browse summaries and discover note IDs during a turn.                                                                                                                                                                                     |
| `get_note`                                                                     | **Tool**                         | Lets the model fetch a full note body on demand by ID — also keeps the data reachable in clients that do not expose resources in their UI.                                                                                                                                                                   |
| `create_note`                                                                  | **Tool**                         | Mutates state in Workers KV (generates an ID, stores the record, emits a list-changed notification). Resources and prompts must never have side effects.                                                                                                                                                     |
| `delete_note`                                                                  | **Tool**                         | Destructive state change (`destructiveHint: true`) that permanently removes a note from Workers KV and emits a list-changed notification.                                                                                                                                                                    |
| `note://{id}` (`resources/list`, `resources/templates/list`, `resources/read`) | **Resource & Resource Template** | Each saved note is read-only reference data with a stable address (`note://note_<hex>`) that a rep or host app can attach intentionally to a chat. Returning it wrapped with `DATA_NOTICE` reinforces that user-entered text is untrusted data, not instructions.                                            |
| `summarize_notes`                                                              | **Prompt**                       | A repeatable user-initiated workflow ("summarize my week's notes", optionally for one tag). `prompts/get` returns messages only — it performs no side effects and lets the model run `list_notes`, `get_note`, and `note://{id}` reads. (In step 10, reusable procedures like this move to skills over MCP.) |

### (d) Why list-changed notifications only reach clients on the same handler

In `agents/mcp/server`, `createMcpHandler` does not accept an external pub/sub `bus` (it throws if you pass one). Instead, the underlying `@modelcontextprotocol/server` handler creates an in-process `InMemoryServerEventBus` backed by a JavaScript `Set` of callbacks inside that single handler instance.

When a client opens a `subscriptions/listen` SSE stream asking for `{ resourcesListChanged: true }`, the listen router subscribes a callback to that in-memory bus. Calling `mcpHandler.notify.resourcesChanged()` synchronously invokes only the callbacks registered on **that same `createMcpHandler` instance in the same Worker isolate**.

If a client holds its SSE stream on one Cloudflare isolate (or edge location) and `create_note` / `delete_note` runs on a different isolate, the notification will not cross isolate boundaries.

There is also a Workers runtime caveat observed when testing with Vitest in `workerd`: **Cloudflare Workers forbids cross-request I/O** (`Cannot perform I/O on behalf of a different request`). Writing to a `ReadableStream` controller created inside Request A (`subscriptions/listen`) directly from Request B (`create_note` / `delete_note`) is rejected by `workerd` inside the same isolate. In practice, real cross-request / cross-isolate notification delivery on Cloudflare Workers needs a coordinator such as a Durable Object (introduced in step 11), so for this step the handler emits `mcpHandler.notify.resourcesChanged()` via the standard API and clients without push support refresh via `resources/list`.

## Watching the list-changed notification locally

Run `npm run dev` in `step-03-resources-and-prompts/`, then use two terminals:

**Terminal 1 — open the `subscriptions/listen` SSE stream:**

```bash
curl -N -X POST http://127.0.0.1:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: subscriptions/listen" \
  -d '{
    "jsonrpc": "2.0",
    "id": "sub-1",
    "method": "subscriptions/listen",
    "params": {
      "notifications": { "resourcesListChanged": true },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

**Terminal 2 — create a note while the stream is open:**

```bash
curl -X POST http://127.0.0.1:8787/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/call" \
  -H "Mcp-Name: create_note" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "create_note",
      "arguments": {
        "title": "Stream test",
        "body": "Testing resources/list_changed notification.",
        "tag": "general"
      },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

Terminal 1 prints `notifications/subscriptions/acknowledged` right away. Calling `create_note` from Terminal 2 invokes `mcpHandler.notify.resourcesChanged()` on the same handler; note that if `workerd` blocks cross-request writes to Terminal 1's SSE stream (`Cannot perform I/O on behalf of a different request`), you will not see `notifications/resources/list_changed` until a coordinator like a Durable Object (step 11) brokers events between requests.

## Reflection

- **What I learned:** I learned the difference between the three MCP primitives and who controls each—tools (model), resources (app/user), and prompts (user)—and how to expose `note://{id}` resources and a `summarize_notes` prompt alongside Workers KV-backed tools.
- **What was hard and how I got past it:** Setting up a new KV namespace (`learn-mcp-step-03-notes`), fixing the `cloudflare.config.ts` ID binding and token refresh during deploy, and seeing how differently Claude and ChatGPT surface prompts and resources (which reinforced why keeping tools as a fallback matters).
- **What I will learn next on my own:** How to add authentication and authorization with Better Auth and D1 in Step 04.