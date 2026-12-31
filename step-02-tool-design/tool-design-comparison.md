# Tool Design Comparison: `do_item` vs. the Notes Toolset

This compares the deliberately badly designed tool in [`src/bad-tool-example.ts`](src/bad-tool-example.ts) (not registered on the server) with the production-style notes tools in [`src/index.ts`](src/index.ts).

## Side-by-side summary

| Design dimension    | Bad tool (`do_item`)                                                          | Good toolset (`list_notes`, `get_note`, `create_note`, `delete_note`)                                                             |
| ------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Tool name**       | `do_item` — vague, matches no user vocabulary                                 | Action + noun in the user's words (`list_notes`, `get_note`, `create_note`, `delete_note`)                                        |
| **Granularity**     | One multi-purpose tool switching on a `mode` string                           | One focused tool per action, with read, create, and delete separated                                                              |
| **Description**     | Omitted — the model has to guess                                              | States what the tool does, what it returns, and which sibling tool to use instead                                                 |
| **Input schema**    | Free-text `mode: z.string()`, unbounded `id`, arbitrary `data: z.record(...)` | Tight Zod 4 schemas: regex ID format, string min/max lengths, `z.enum(...)` tags/sort, defaults, and `.describe()` on every field |
| **Output shape**    | Bare `"ok"` (no ID!) or raw JSON dump of everything                           | `outputSchema` + `structuredContent` matching the schema, plus a short human-readable text summary and `dataNotice`               |
| **Annotations**     | None — host cannot distinguish safe reads from deletes                        | `readOnlyHint: true` on `list_notes` and `get_note`; `destructiveHint: true` on `delete_note`; `openWorldHint: false` on all four |
| **Error handling**  | Throws `Error("ERR_404")` / `Error("BAD_MODE")`                               | Returns `{ isError: true, content: [...] }` with a plain message explaining what failed and what to call next (e.g. `list_notes`) |
| **State / storage** | Module-level `Map` (lost across Worker isolates and deploys)                  | Shared Cloudflare Workers KV bound as `env.NOTES`, with eventual consistency documented                                           |

## Why the well-designed tools get called correctly more often

1. **Tool discovery finds them.** Clients like claude.ai search tool names and opening description words to decide which tools to load. A user who says _"save a note about Karachi Foods"_ matches `create_note` and _"Save a new Stockroom account note"_, whereas `do_item` offers nothing to match.
2. **The model doesn't guess parameter values.** In `do_item`, nothing tells the model whether deleting expects `"delete"`, `"remove"`, or `"del"`. In the good toolset, deleting is its own tool (`delete_note`) and category values are constrained by `z.enum(["lead", "follow-up", "pricing", "support", "general"])`, so invalid values fail early before reaching storage.
3. **Follow-up calls actually work.** `do_item` replies `"ok"` after creating a record, leaving the model without an ID to read or delete later. `create_note` returns the generated `note_...` ID in both text and `structuredContent`.
4. **Hosts can protect users.** Because `list_notes` and `get_note` are marked `readOnlyHint: true` and `delete_note` is marked `destructiveHint: true`, hosts can auto-approve reads while prompting the user before deleting. With `do_item`, a harmless list and an irreversible delete share one tool, so the host has to treat every call as risky.
5. **Errors lead to recovery instead of dead ends.** Throwing `ERR_404` tells the model nothing about whether the server crashed or the ID was wrong. Returning `isError: true` with _"Note was not found. Call list_notes to see available note IDs"_ lets the model recover on its next turn.
6. **Context stays small and safer.** `list_notes` returns paginated summaries (`preview` instead of full `body`), and every read result labels note text as user-entered data rather than instructions.
