# MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the tracker's tenant, check and PR-portal operations as MCP tools at `POST /mcp`.

**Architecture:** A `McpModule` with one controller. Per request it builds a stateless `McpServer` +
`StreamableHTTPServerTransport`; tools are registered by a pure `registerTools(server, deps)` that calls
`TenantsService`, `TrackerService`, `PrPortalService` in-process. Auth is the existing global `ApiKeyGuard`.

**Tech Stack:** NestJS 12 (ESM), `@modelcontextprotocol/sdk`, zod 4, vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-mcp-server-design.md`

## Global Constraints
- No tool returns `gckeyPassword`, `gckeyTotpSecret` or the PR portal password (services already return `PublicTenant`).
- No delete-tenant tool; no Coolify control.
- `/mcp` is not `@Public()`: the guard applies.

## Review Focus
- `run_check` on a disabled or unknown tenant → `isError` result, not a hang.
- `run_check` with `wait` when the check takes > 120 s → returns `{ status: 'queued-or-running', position }`, not an error.
- `create_tenant` with an invalid UCI/TOTP → `isError` with the zod issues, nothing saved.
- `get_check` hides `details`/`history` raw payload unless `raw: true`.
- PR-portal tools when `PR_PORTAL_EMAIL` is unset → `isError` "not configured".

---

### Task 1: Tools

**Files:**
- Create: `src/mcp/mcp.tools.ts`, `src/mcp/mcp.tools.spec.ts`
- Modify: `src/tracker/tracker.module.ts` (export `TrackerService`), `src/pr-portal/pr-portal.module.ts` (export `PrPortalService`), `package.json` (add `@modelcontextprotocol/sdk`)

**Interfaces:**
- Produces: `registerTools(server: McpServer, deps: McpDeps, opts?: { pollMs?: number; waitMs?: number }): void`
  where `McpDeps = { tenants: TenantsService; tracker: TrackerService; prPortal: PrPortalService }`.
- Tools: `list_tenants`, `get_tenant{id}`, `create_tenant{...tenantCreateSchema}`, `update_tenant{id, patch}`,
  `run_check{id, wait=true}`, `get_status{id}`, `list_checks{id, limit=20}`, `get_check{checkId, raw=false}`,
  `pr_portal_status`, `pr_portal_checks{limit=20}`, `pr_portal_check`.
- Result: `{ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }`; thrown errors → `isError: true` with the message (zod failures include flattened issues).

- [ ] Step 1: tests with `InMemoryTransport` + `Client` and fake deps: list returns tenants; `create_tenant` with bad uci → `isError`, `create` not called; `run_check` disabled → `isError`; `run_check` wait resolves when a check with `startedAt >= request` is not `running`; wait timeout → `status: 'queued-or-running'`; `get_check` strips `details`/`history` unless `raw`; pr tools with `enabled=false` → `isError`.
- [ ] Step 2: run `npx vitest run src/mcp` → FAIL (module missing).
- [ ] Step 3: implement. `run_check` = `tenants.get` (404 → error), refuse if `!enabled`, `tracker.enqueue(id,'manual',true)`, then poll `tracker.list(id,1)` every `pollMs` (2000) up to `waitMs` (120000).
- [ ] Step 4: tests pass; `npx tsc --noEmit -p tsconfig.json` clean.
- [ ] Step 5: commit.

### Task 2: HTTP endpoint

**Files:**
- Create: `src/mcp/mcp.controller.ts`, `src/mcp/mcp.module.ts`, `src/mcp/mcp.controller.spec.ts`
- Modify: `src/app.module.ts` (import `McpModule`), `README.md` (MCP section)

**Interfaces:**
- Consumes: `registerTools` from Task 1.
- `POST /mcp` → stateless transport (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), `transport.handleRequest(req, res, req.body)`; `GET`/`DELETE /mcp` → 405.

- [ ] Step 1: supertest e2e on a Nest app with fake services: `initialize` + `tools/list` returns 11 tools with a valid key; no key → 401.
- [ ] Step 2: fails; Step 3: implement; Step 4: passes, full `npx vitest run` + lint green.
- [ ] Step 5: commit, PR, merge to `main` (CI builds the image).

### Task 3: Deploy (ops, no code)
- [ ] Copy `pr_portal_checks` rows from the `ircc-pr-portal` DB into the `ircc-tracker` DB; set `PR_PORTAL_*` envs on `zfpbpfnu1spmaylpwg4m39d2`; stop `ax8oyvvz6rjrjy6o5lusyh9w`.
- [ ] Bind the port to `192.168.18.4:3460`; start the service with `?latest=true`.
- [ ] Add `ircc.hermanyiqunliang.com → http://192.168.18.4:3460` to the EliteBook tunnel ingress + DNS route.
- [ ] Verify: `curl https://ircc.hermanyiqunliang.com/health` 200; MCP `tools/list` with key; register in Claude Code.
