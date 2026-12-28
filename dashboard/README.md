# MultiVision dashboard

Run `multivision dashboard` from a regular terminal. You can open it without
a registered project. On a fresh install, Task Workflow starts empty and
Diagnostics, AI Connections and Agent Management are available. Use the private
local dashboard link to view or change the owner’s shared team without registering
a project. Task submission still requires a separate project or folder authorization.

The **Folder** filter lists existing registered projects and folders found in
your own task history. It also works on archived tasks. Listing a one-off
folder never registers it or carries a previous approval forward. To use
project-bound controls, open `multivision dashboard PROJECT` for a registered
project. The manually enrolled client flow below remains available for scoped
access.

The dashboard shows up to 100 recent tasks for an enrolled project, task progress,
blockers, an on-demand live team observation, and saved report excerpts.

In an owner terminal, enroll an allowlisted project using the existing flow.

```powershell
node src/cli.cjs client-enroll YOUR_PROJECT read
$env:HSO_CLIENT_CREDENTIAL_FILE = 'ABSOLUTE_CREDENTIAL_FILE_PATH'
node dashboard/server.cjs
```

Open the loopback address printed by the server. Stop it with Ctrl+C.
Use a dedicated read profile. The credential stays on the server side and
the MCP server checks it for each request. See [client enrollment](../docs/CLIENT-ADAPTERS.md)
for expiry and revocation. Live observations use the same ownership checks as MCP.

The Configuration section shows the enrolled project and the role runtimes and models
from the active Herdr configuration. Configure Codex or OpenCode through the
[runtime configuration guide](../docs/MULTI-HARNESS.md) before starting the dashboard.
Enroll with `submit` instead of `read` to enable the read-only task form.
Choose the project during enrollment. Each dashboard process serves one enrolled project.


## Apply Codex role settings

In the normal dashboard, open Agent Management, choose an installed runtime’s
verified model, select **Review and apply**, and confirm. Agent settings are
shared across projects in this installation. The server validates the model and
checks for active tasks and stale settings before writing an exact backup and
saving the change. Running agents and instructions are not changed. A manual
read-only client or explicit preview shows the same roster with editing disabled.

## Refresh MCP servers

In Agent Management, select a Codex role and click Refresh MCP servers.
The list comes from the installed Codex CLI. A project-free owner dashboard
checks the user profile without selecting a project checkout. The list is not
a live connectivity check or a per-model entitlement.
Review and apply saves only selected, registered MCP servers in the chosen
role's mcpServers object. An empty selection means no MCP servers. Before writing,
Herdr rechecks the Codex inventory and never changes global Codex configuration.
A protected Herdr session entry cannot be selected in this dashboard.
At start or resume, Herdr disables all registered but unselected servers for
an applied role, including servers installed later. When Codex supplies unselected Computer Use through bundled plugins, Herdr disables plugins for that launch only and verifies the resulting MCP inventory. It refuses to launch if
inventory is unavailable or a selected server disappeared. Until a role uses
this selection mode, its existing MCP overrides retain their old behavior.


## AI Connections and local models

### Capability approval profiles

In Settings, toggle Routine for a capability and review the confirmation before saving. The Task Workflow shortcut toggles the Delegate and collect profile only. New tasks pin the reviewed preferences; active agents and accepted tasks retain their existing permissions. The previous coordinator Routine preference is retained on upgrade.

The global check catalog lists exact named invocations such as `npm test`. Choose checks deliberately: the same command can run repository code in different projects. The saved list is only used for an explicitly testing-authorized task. No check is enabled by default, no arbitrary shell command can be added through this catalog, and these preferences do not weaken runtime sandbox restrictions or deny rules. The scoped coordinator broker can reduce its existing native tool prompts. Normal project checks still require native approval where the harness asks; a synthetic fixed-check result does not prove automatic shell authorization.

AI Connections shows the Codex CLI and OpenCode separately. Refresh either card
to check the runtime, its Herdr integration, and its reported model list.

For OpenCode local models, set an absolute `OPENCODE_CONFIG` path in the terminal
that starts the dashboard, or use the project's OpenCode config. Configure a
loopback HTTP provider with an explicit port and a `/v1` base path. Discovery
lists only models declared in that provider configuration and reported by its
`/v1/models` endpoint. It does not send credentials, start the local server,
install a Herdr integration, or change a role's launch permissions.

Agent Management has one model picker. It preserves the saved choice when a
catalog is unavailable. Discovering a model does not authorize switching a
role to a different runtime.

### Start the dashboard and Herdr on Windows

Run `multivision` in an interactive terminal. It prints the private dashboard link and starts the local Herdr server if installed and stopped. Use `multivision dashboard` to view tasks without starting Herdr, or use **Settings → Herdr settings → Start Herdr server** when you need it. The setup wizard can finish with the server stopped.

Confirm **Ctrl+C** in the dashboard terminal to close the dashboard only. Herdr stays online and accepted handoffs continue. Stop Herdr separately only after checking for queued or running work.

## Dashboard maintenance map

The browser loads classic deferred scripts in order. No build step is needed.
- index.html defines navigation, semantic sections, dialogs and review controls.
- app.js owns startup, API access, tasks, connections, assignments and the shared confirmation flow. reviewManagement sends the exact eligible and retained records to that flow.
- inventory.js binds lists and refresh controls using the application services. Managed records use owner IDs. Native records use a session and workspace or pane pair. Never join by display label or bare workspace ID.
- style.css supplies component styles. product.css owns the shell, theme and inventory layout. Keep both in the asset map, package allowlist and synthetic browser routes.
- server.cjs authenticates the owner, expires and consumes one review at a time and revalidates state on apply. owner-review.cjs builds the plan and public preview. workspace-lifecycle, team-recovery, herdr-sessions and native-cleanup retain their own evidence and exit rules.

Design direction: a compact operations console with a dark navigation rail, a cyan orbital mark and quiet status colors. Keep the next action by the record. Show partial inventory and blocked reasons immediately. Put secondary evidence in disclosures. Keep review details available before approval.

Verify with the dashboard UI tests, owner-management and native-cleanup suites. Use synthetic fixtures for visual comparisons, never a live session.
