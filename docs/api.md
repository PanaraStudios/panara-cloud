# API and MCP server

Everything the panel's UI does is available over HTTP with an API key, described by an
OpenAPI document, and offered to AI clients as tools through an MCP server built into the
panel.

| | URL |
|---|---|
| Base URL | `https://<panel>/api/v1` |
| OpenAPI 3.1 document | `https://<panel>/api/v1/openapi.json` (no key needed) |
| API reference | Settings → API keys → API reference |
| MCP server | `https://<panel>/api/mcp` |

## Authentication

Create a key in **Settings → API keys**. It is shown once. Send it with every request, in
either header:

```
x-api-key: pnr_...
Authorization: Bearer pnr_...
```

A key acts **as the user who created it, inside the organization it was created for**:

- Every call runs the same permission checks as the panel. A member's key can do what that
  member can do, an admin's key what an admin can do. Members need the "Access to API"
  grant.
- A key never reaches another organization, including other organizations its user belongs
  to. Calls that name one, or a project, service or server of one, answer
  `403 This API key belongs to another organization`.
- Instance-level operations (panel settings and updates, panel backups, instance email) need
  what they need in the panel, an administrator of the instance's root organization, and a
  key of that organization.
- A key never creates, removes or changes people or their access: no accounts, invitations,
  password reset links, deactivation, account deletion or member permissions (see "What a key
  cannot call"). Reading the member list and a member's permissions is allowed.
- Removing the member deletes their keys of that organization; deactivating or deleting the
  account deletes their keys of every organization. Inviting the person again does not bring
  an old key back. Revoking the "Access to API" grant, or lowering the role of a member who
  does not hold it, deletes that member's keys of the organization, so granting access again
  starts with no keys. All of these take effect on the key's next request.

Two things to know before handing a key to a script or a service:

- **Revoking a key stops new calls, not one already running.** The key is checked when a call
  starts. The call then runs to the end with a short-lived internal token (it lives about 11
  minutes, longer than the longest action), so a call in flight when the key is revoked, its
  member removed or it expires still finishes. Nothing new starts with it. Sandbox sessions
  (see "Sandboxes from a script") are the exception: deleting the key ends the ones it
  opened and kills the sandboxes they ran in, and once it expires they end at their next
  command.
- **A key of the root organization carries instance-level power.** The instance's root
  organization is the instance administrator's first organization, and its owners and admins
  manage the panel itself. A key of one of them can update and reload the panel, run and
  restore panel backups, change instance email and the panel's domain, and act on the panel
  host. Give such keys only to what needs that, prefer a key of a non-admin member or of
  another organization, and set an expiry.

`GET /api/v1/me` answers who a key acts as:

```bash
curl https://panel.example.com/api/v1/me -H "x-api-key: $PANARA_CLOUD_KEY"
# {"userId":"...","organizationId":"...","role":"owner"}
```

## Calling a function

Each operation is a function named `<module>.<function>`, for example `projects.list` or
`applications.deploy.start`. Call it with `POST /api/v1/call/<name>` and a JSON object of
arguments; an empty body means no arguments.

```bash
curl -X POST https://panel.example.com/api/v1/call/projects.create \
  -H "x-api-key: $PANARA_CLOUD_KEY" \
  -H "Content-Type: application/json" \
  -d '{"organizationId":"<organizationId>","name":"shop"}'
# {"data":{"projectId":"...","environmentId":"..."}}
```

Functions come in three kinds, listed for each one in the reference:

- **query**: reads data and changes nothing. Queries also answer
  `GET /api/v1/call/<name>?args=<URL-encoded JSON object>`.
- **mutation**: changes data in one transaction.
- **action**: may call other services (a Git provider, DNS, S3) and take longer.

A successful call answers `200` with `{"data": <result>}`. Most functions that start work on
a server (a deploy, a backup) return at once with a job id; read its state with
`jobs.get` and its output with `jobs.logs`.

Arguments and results use Convex's JSON encoding. Plain JSON covers almost everything;
document ids are strings. The two special forms are 64-bit integers,
`{"$integer": "<base64 of 8 little-endian bytes>"}`, and binary data,
`{"$bytes": "<base64>"}`.

### Uploads

Functions that take an uploaded file (`applications.deploy.dropDeploy`,
`platform.projectTransferNode.importProject`, `account.updateLogo`) work in two steps: call
the matching `generate...UploadUrl` function, `POST` the file to the URL it returns, and pass
the `storageId` from that response to the function. Send the file with its `Content-Type`:
`application/zip` for a zip, `application/json` for an export file, and `image/png`,
`image/jpeg`, `image/gif` or `image/webp` for a logo. An upload stored as anything else is
refused.

## Sandboxes from a script

A key can create a sandbox and then use it: run commands in it and copy files in and out.
Using it needs a key created with **Allow sandbox commands** on (`sandbox: true` in
`platform.apiKeys.create`); other keys can create and manage sandboxes but not open
sessions on them. Keys can't be changed after they are made, so create a new one to turn it
on.
`live.sandboxes.create` makes one and `live.sandboxes.get` shows when it is `running`;
`live.sandboxes.openSession({ sandboxId })` then opens a live session on it:

```json
{"data":{"sessionId":"...","token":"...","path":"/live?token=...","url":"wss://live.example.com/live?token=...","expiresAt":1765700000000}}
```

Connect a WebSocket to `url`, or, when it is `null`, to `path` on the panel's own address
(`wss://<panel>/live?token=...`), before `expiresAt` (one minute). The token works once. Send
an `Origin` header with the panel's address: the endpoint also serves the panel's pages and
refuses other origins. After a `{"type":"ready"}` frame, each request is a JSON object with a
`type` and an `id` you choose, answered with frames carrying the same `id`:

| Request | Answer |
|---|---|
| `{"type":"exec","id":"1","cmd":"python3 main.py","cwd":"/home/user","timeoutMs":60000,"env":{"K":"V"}}` | `stdout` and `stderr` frames (`data`), then `{"type":"exit","code":0,"timedOut":false,"truncated":false}`. `cwd`, `env` and `timeoutMs` (1 s to 10 min, default 1 min) are optional |
| `{"type":"writeFile","id":"2","path":"/home/user/main.py","content":"<base64>","encoding":"base64","mode":420}` | `{"type":"result","ok":true,"data":{"path":"...","size":123}}` |
| `{"type":"readFile","id":"3","path":"/home/user/out.txt","encoding":"base64"}` | `{"type":"result","ok":true,"data":{"path":"...","size":123,"encoding":"base64","content":"..."}}` |
| `{"type":"listFiles","id":"4","path":"/home/user"}` | `{"type":"result","ok":true,"data":{"path":"/home/user","entries":[...]}}` |

Commands run one at a time, as the sandbox's unprivileged user; files are at most 10 MB. A
failed request answers `{"type":"result","ok":false,"error":"..."}`. Every request counts as
activity and pushes the sandbox's idle timeout back. It also counts against the key's rate
and usage limits like an API call; one over a limit is refused and the session stays open.
At most four requests wait or run at once, with up to 32 MB of file content between them;
more are answered `Busy`. The session closes after 30 minutes without a request, when the
sandbox stops, or when the key is deleted. Deleting the key also kills the sandbox, since a
command it started could otherwise keep running.

A session reaches that one sandbox and nothing else: a key cannot open terminals, file
browsers, log streams or anything else on a server (`live.sessions.open` is not served), and
the agent refuses a key any session that is not a sandbox's. Opening one needs the same as in
the panel: the sandbox belongs to the key's organization, the key's user may use sandboxes,
and the sandbox is running. It is recorded in the audit log as `terminal.open`.

### The sandbox client

`scripts/sandbox.mjs` in the repository does all of this with no dependencies (Node 22 or
later):

```bash
export PANARA_CLOUD_URL=https://panel.example.com
export PANARA_CLOUD_API_KEY=pnr_...
export PANARA_CLOUD_SANDBOX_ID=$(node scripts/sandbox.mjs create --template python)
node scripts/sandbox.mjs put ./main.py /home/user/main.py
node scripts/sandbox.mjs exec "python3 main.py > out.txt"   # streams output, exits with its code
node scripts/sandbox.mjs get /home/user/out.txt ./out.txt
node scripts/sandbox.mjs kill
```

`create` takes `--template` (default `base`), `--image` and `--timeout-ms` (the idle
timeout), waits until the sandbox runs and prints its id. `exec` takes `--timeout-ms` and
`--cwd`. Every command but `create` acts on `--sandbox <id>` or `PANARA_CLOUD_SANDBOX_ID`.
The client never prints the key, sends it only to an `https://` address (or `localhost`),
and does not follow redirects.

## Errors

Errors answer a JSON object `{"error": "<message>"}` with one of these statuses:

| Status | Meaning |
|---|---|
| `400` | The arguments are not a JSON object, do not match the function's arguments, or were rejected by the function (the message says why) |
| `401` | Missing, malformed, unknown or expired API key |
| `403` | The key's user may not do this, the target belongs to another organization, or the function is not available with an API key |
| `404` | Unknown function, or the function reports that something was not found |
| `405` | `GET` on a mutation or an action |
| `413` | The arguments are larger than 4 MB |
| `429` | Rate limit or usage limit of the key exceeded; a rate limit answers with `Retry-After` in seconds |
| `500` | The function failed unexpectedly. The cause is in the panel's logs, never in the response |
| `502`, `503` | The panel could not reach its backend, or the API is not configured |

## Rate limits

Each request counts against its key, whatever it answers. A key without its own limit gets
120 requests per minute (`API_RATE_LIMIT_PER_MINUTE` on the Convex deployment changes the
default). When creating a key you can give it its own rate limit (requests per time window)
and a total request quota with an optional refill. "Last used" on a key is updated at most
once a minute.

The panel also bounds the person holding the keys, whatever limits the keys were given:

- **Per-user ceiling.** All keys of one user, in every organization, share
  `API_RATE_LIMIT_CEILING_PER_MINUTE` requests per minute (default 600, set on the Convex
  deployment). A key's own rate limit cannot be set above the ceiling (scaled to its time
  window), and the default limit is never higher than it. Past the ceiling, requests answer
  `429` with `Retry-After`.
- **Invalid keys.** Requests with an unknown or expired key are limited to 30 per minute per
  client address and 300 per minute for the whole panel; past either, they answer `429` with
  `Retry-After` and are not looked at further. Valid keys are never counted here, so a client
  sending bad keys cannot lock anyone's working key out. The client address is known only for
  requests that come through the panel's own `/api/v1` and `/api/mcp` routes, which prove it
  to Convex with `PANARA_CLOUD_PROXY_SECRET`; it is the address the panel's Traefik saw
  (behind Cloudflare, a Cloudflare address; on an install without a domain, the address
  that connected to the panel's port, whatever the client put in `X-Forwarded-For`). See
  [The client address](architecture.md#the-client-address).
  Requests sent straight to the Convex site URL have no trusted address and use only the
  panel-wide budget.

## OpenAPI

`/api/v1/openapi.json` is an OpenAPI 3.1 document of every function the API serves:
arguments, result (where the function declares one), kind, and the module it belongs to as
its tag. It is built from the functions' own argument validators, so it matches the running
version. Use it with client generators and API tools; the panel's own reference page renders
the same document.

## MCP server

The panel is an MCP server (Streamable HTTP, stateless, plain JSON responses: no event
stream to keep open) at `/api/mcp`, with one tool per API function plus `whoami`. It takes
the key from the same headers as the API, never a cookie, and refuses requests that carry an
`Origin` header, so browsers (and pages on other sites) cannot use it; connect an MCP client. Tools are named after the function with underscores
(`projects_list`, `applications_deploy_start`); queries are marked read-only and removals
destructive. A tool call is an API call: the same key, permissions, organization scope and
rate limits apply. Each tool call counts as one request against the key, and so do
connecting and listing the tools.

Claude Code:

```bash
claude mcp add --transport http panara-cloud \
  https://panel.example.com/api/mcp \
  --header "Authorization: Bearer $PANARA_CLOUD_KEY"
```

Clients configured with an `mcpServers` block:

```json
{
  "mcpServers": {
    "panara-cloud": {
      "type": "http",
      "url": "https://panel.example.com/api/mcp",
      "headers": { "Authorization": "Bearer <your API key>" }
    }
  }
}
```

OpenAI Codex CLI, in `~/.codex/config.toml`:

```toml
[mcp_servers.panara-cloud]
url = "https://panel.example.com/api/mcp"
bearer_token_env_var = "PANARA_CLOUD_KEY"
```

Codex sends the key from `PANARA_CLOUD_KEY` as a bearer token, so set that variable before
starting it. `codex mcp add panara-cloud --url https://panel.example.com/api/mcp
--bearer-token-env-var PANARA_CLOUD_KEY` writes the same table, and `codex mcp list` shows it.

### Fewer tools

The full list is several hundred tools, more than some clients handle well. `groups` on the
URL keeps only the named groups or modules:

```
https://panel.example.com/api/mcp?groups=projects,applications,databases
https://panel.example.com/api/mcp?groups=applications.deploy,jobs
```

A group is the first part of a function's name (`applications`, `compose`, `databases`,
`environments`, `infra`, `jobs`, `live`, `platform`, `projects`, `servers`, `sources`, ...);
a module is everything before the function (`applications.deploy`). `whoami` is always
there. The reference page lists the groups. `groups` takes at most 100 names.

One request may carry a JSON-RPC batch of up to 100 messages; a longer one is refused with
`Invalid Request` and nothing in it runs. The key of a batch is checked once before its
messages are answered, which counts as one request against the key's rate limit on top of
the batch's tool calls.

### Connect with a sign-in instead of a key

An AI app that adds a remote MCP server as a connector by its URL, such as claude.ai or
ChatGPT, needs only `https://<panel>/api/mcp`: no key. The app learns from the panel's OAuth
documents where to sign in (`/.well-known/oauth-protected-resource/api/mcp`, then
`/.well-known/oauth-authorization-server`), registers itself (dynamic client registration at
`/api/oauth/register`, or a client ID metadata document), and opens the panel's consent page,
`/oauth/authorize`, in the browser. There the user, signed in to the panel, sees the app's
name (as the app gives it; the panel cannot check it) and the address it returns to, picks one
organization and picks what the app may do:

| Permission | The app may |
|---|---|
| `mcp:read` | call queries: the read-only tools. These see everything the user can see, environment variables and secrets included |
| `mcp:write` | also call every other tool the user's role and grants allow, as an API key would: deploy, change settings and run any container on the user's servers |
| `mcp:sandbox` | also run sandbox commands, as a key with "Sandbox commands" does. Never ticked by default |

Connecting asks the user to confirm it's them first (as for a dangerous action), whatever the
organization's step-up setting. The app then gets an access token that lasts an hour and a
refresh token it swaps for new ones; a refresh token works once, lasts 30 days, and one used
twice ends the connection. The exception is a retry within two minutes whose earlier answer
was never used (it got lost on the way): that gets a fresh pair, and the unused answer stops
working. The flow is OAuth 2.1: PKCE with `S256` is required, tokens are bound
to `https://<panel>/api/mcp` (the `resource` parameter), and `/api/oauth/revoke` revokes a
token. The tokens work only at `/api/mcp`; `/api/v1` refuses them. Without a credential
`/api/mcp` answers `401` with `WWW-Authenticate: Bearer resource_metadata="..."`; a token it
does not accept (expired, revoked, for another server) gets `401` with `error="invalid_token"`,
so the app refreshes or signs in again.

Registration is limited per network (an IPv4 /24 or IPv6 /64: 30 at once, then 20 every 10
minutes), with wider limits for the blocks around it (an IPv4 /16 or IPv6 /48, and an IPv6 /32).
It is accepted only through the panel's own address, whose proxy proves the client address with
`PANARA_CLOUD_PROXY_SECRET` (the installer sets it; in development set it on both the deployment
and the shell running `vite`). A registration nobody approves is deleted after an hour, and past
a panel-wide rate each new one replaces the oldest that nobody has opened a consent screen for.

A connection acts as the user who approved it, in the organization they picked, exactly as an
API key of theirs would: role, grants, the deny list below, step-up rules, rate limits, and
audit entries, which name the app (`OAuth: <app name>`). It ends when the user disconnects it
in **Settings → API keys → Connected apps** (an admin may disconnect a member's app), and when
the user loses "Access to API", is deactivated, leaves the organization or is deleted. Each
user may connect 20 apps per organization, besides their 50 keys. Connections are not API keys
and are not listed among them.

A connected app lists a short set of everyday tools by default, not several hundred:

- `whoami`, and `search_tools`, which finds any other tool by what it does and returns its
  name, description and input schema. The app may call any tool it finds.
- Reading: `projects.list`, `projects.get`, `environments.list`, `environments.get`,
  `environments.services`, `applications.applications.listByEnvironment`,
  `applications.applications.get`, `applications.deploy.listDeployments`, `compose.crud.list`,
  `compose.crud.one`, `compose.deploy.listDeployments`, `databases.databases.list`,
  `databases.databases.one`, `servers.list`, `servers.get`, `infra.domains.listByOwner`,
  `jobs.listRecent`, `jobs.deployments`, `jobs.get`, `jobs.logs`.
- Running services: `deploy`, `redeploy`, `start`, `stop` (and `reload` for applications and
  databases) of `applications.deploy`, `compose.deploy` and `databases.databases`.

`groups` works as above for a connection too, and `?groups=all` lists every tool. A read-only
connection lists only read-only tools; calling a tool it was not given answers with an error
that names the missing permission. An API key keeps the full list by default (`?groups=all`
is the same list), so clients set up with a key see no change.

## Behind Cloudflare or another CDN

The API works behind a proxying CDN. Every answer of `/api/v1/*`, `/api/mcp` and `/api/oauth/*` is sent with
`Cache-Control: no-store`, so it is never cached or handed to another caller, including
`GET /api/v1/call/<name>?args=...`; a key is accepted only in a header, never in the URL. The
panel's own sign-in routes (`/api/auth/*`) are sent the same way. The
OpenAPI document holds no data and may be cached for 5 minutes. The panel trusts only the
client address its own reverse proxy saw (see "Rate limits"), not `CF-Connecting-IP`, which
anyone reaching the origin directly could send.

Cloudflare ends a request after about 100 seconds. A call answers when its function returns;
almost every operation that takes long (deploys, backups, builds) returns a job id at once,
but an action that waits on another service (a Git provider, S3, a secret manager) can take longer
and then reaches the client as Cloudflare's timeout while it still finishes on the panel.
Check its effect before repeating it, or call the API on a hostname that bypasses the proxy.

## What a key cannot call

Every public function is served unless it is on this list. A new function has to be added to
the served list or to the deny list before the backend's tests pass
(`packages/backend/convex/platform/lib/apiPolicy.ts`).

| Functions | Why |
|---|---|
| `agent.*`, `applications.agent.*`, `compose.agent.*`, `databases.agent.*`, `infra.agent.*`, `live.agent.*`, `platform.agent.*`, `sources.agent.*`, `applications.rollbackImages.getContext`, `infra.mounts.getMountFileContext`, `live.monitoringHistory.record`, `platform.vaultActions.resolveForJob`, `serviceEvents.reportRuntime`, `serviceEvents.watchTargets`, `updates.ensureCheck`, `updates.record` | Called by the Panara Cloud agent with its own credentials |
| `platform.apiKeys.*` | API keys are managed by a signed-in user in the panel; a key cannot create, list or revoke keys |
| `platform.oauth.*` | Apps are connected and disconnected by a signed-in user in the panel; neither a key nor an app's token can approve, list or revoke connections |
| `account.changeEmailWithoutConfirmation`, `account.generateAvatarUploadUrl`, `account.updateAvatar`, `account.revokeSession`, `account.revokeOtherSessions`, `account.setDefaultOrganization` | Change the signed-in user's own account, which needs a browser session. Password, email, two-factor and passkey changes, and deleting an account or an organization, go through the sign-in system and are not functions at all |
| `account.security`, `account.sessions`, `auth.getCurrentUser` | Read the signed-in user's own account and sessions |
| `account.organizations`, `live.sessions.mine` | List things of the user in every organization; a key acts for one |
| `sources.github.beginManifest`, `sources.github.beginInstall`, `sources.gitlab.beginAuthorize`, `sources.gitea.beginAuthorize` | Start a flow that continues in the browser and returns to the panel |
| `live.sessions.open` | Opens a terminal, file browser or live log stream for the browser on the agent's WebSocket endpoint. A key opens sessions on its sandboxes with `live.sandboxes.openSession` instead (see "Sandboxes from a script") |
| `users.createWithCredentials`, `users.invite`, `users.passwordResetLink`, `users.setDeactivated`, `users.removeAccount`, `account.removeInvitation`, `permissions.assign` | People and access are managed by a signed-in user in the panel. A key that could create an account, or take one over with a reset link, would leave behind a credential that outlives the key. The functions refuse an API key themselves too. Changing a member's role and removing a member go through the sign-in system and are not functions at all |
| `platform.onboarding.*`, `account.registrationOpen`, `email.status`, `updates.view`, `updates.setAutoCheck`, `updates.dismissNotice` | Internal to the panel's own pages |
| `audit.*` | The audit log is read in the panel: by owners and admins for the organization, by each user for their own account |
| `favorites.*` | Each person's own sidebar favorites, pinned in the panel |
| `security.*` | An organization's security settings are changed by a signed-in owner or admin, after confirming their identity |

A denied function answers `403` with the reason.

## How it works

`/api/v1/call/<name>` is handled by the Convex backend (`convex/platform/lib/apiGateway.ts`):

1. The key is checked, counted against its limits and marked as used, in one transaction.
2. The function name is looked up in the generated list of public functions and the deny
   list.
3. The backend signs a short-lived token for the key's user that carries the key's
   organization, and calls the function through its own function API with it. The function
   runs exactly as it does for the panel's UI; the access helpers (`convex/lib/access.ts`)
   see the token's organization and refuse any other. The token is created and used inside
   the backend and never returned to a client.

The token is signed with the key pair the agent's tokens already use, so a panel that is
upgraded needs no new secret or setting. On an install whose Convex backend does not listen
on port 3210 inside its container, set `PANARA_CLOUD_FUNCTION_API_URL` on the Convex
deployment to the address the backend answers on.

The list of functions and the catalog the OpenAPI document and MCP tools are built from are
generated from the code:

```bash
pnpm --filter @panara-cloud/backend generate:api
```
