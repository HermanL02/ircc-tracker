# MCP server for IRCC Tracker — design

Date: 2026-12-16 · Status: approved (approach A)

## Why
The owner wants Claude to drive the tracker directly: add a person to watch, start a check, and read
status/history, instead of SSH plus curl through a loopback-only port.

## Goals
- A remote MCP endpoint, Streamable HTTP, at `POST /mcp` in the existing NestJS app.
- Covers both trackers: GCKey tenants and the Permanent Residence Portal.
- Public at `https://ircc.hermanyiqunliang.com`.

## Non-goals
- OAuth. Header auth (`x-api-key`) works for both Claude Code and claude.ai custom connectors.
- Starting/stopping the Coolify service from MCP.
- Deleting tenants from MCP (stays an HTTP-API-only action).

## Anti-goals
- Any tool output that returns a GCKey password, TOTP secret or PR portal password.
- Unauthenticated access to anything except `/health`.

## Approaches
- **A. MCP inside the tracker app (chosen).** New `src/mcp/` module, tools call the existing
  services in-process. Merge the PR portal service into the main service so one endpoint covers
  everything. Least code, one place to change when the API grows.
- B. Separate MCP gateway container proxying both HTTP APIs. Rejected: an extra container and key,
  and every API change has to be mirrored.

## Design
- **Transport:** `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport`, stateless (new
  server + transport per request), mounted at `/mcp` behind the existing `ApiKeyGuard`
  (`x-api-key` or `Authorization: Bearer`).
- **Tools** (input validated with zod, shared with the REST schemas):
  - `list_tenants`, `get_tenant(id)`
  - `create_tenant(...)` — `tenantCreateSchema`; credentials write-only
  - `update_tenant(id, patch)` — `tenantUpdateSchema` (enable/disable via `enabled`)
  - `run_check(id, wait?)` — queues a priority check; with `wait` (default true) polls until it
    finishes or ~120 s, then returns the result
  - `get_status(id)`, `list_checks(id, limit?)`, `get_check(checkId)` (raw responses omitted
    unless `raw: true`)
  - `pr_portal_status`, `pr_portal_checks(limit?)`, `pr_portal_check` (run now)
- Tool results are JSON text; errors map Nest HTTP exceptions to `isError` results.

## Deployment
- Main service `ircc-tracker` (`zfpbpfnu1spmaylpwg4m39d2`, currently stopped) gets the
  `PR_PORTAL_*` env vars; the `pr_portal_checks` rows are copied from the `ircc-pr-portal` DB,
  then that service is stopped.
- Port bound to the Dell LAN address; `ircc.hermanyiqunliang.com` added to the existing
  Cloudflare Tunnel ingress on the EliteBook (same pattern as `nvr`).
- Claude Code: `claude mcp add --transport http ircc https://ircc.hermanyiqunliang.com/mcp --header "x-api-key: …"`.

## Left to the builder
Tool descriptions, result shaping, test layout.
