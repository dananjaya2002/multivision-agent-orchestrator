# Windows release-candidate quickstart

Use a clean checkout and a disposable Git project for this walkthrough. Do not run it over a live Herdr installation or expose the dashboard outside loopback. The project README should contain a unique marker; the test prompt should not contain the marker.

## 1. Verify the prerequisites

In a fresh PowerShell terminal, run:

```powershell
node --version
npm.cmd --version
Get-Command codex -All
codex --version
Get-Command herdr -All
herdr --version
```

Use the latest Node.js 24 LTS for new installations. Stable Node.js 24 and newer satisfy the recommended version without an update prompt. Node.js 22 and 23 meet the minimum requirement, but setup offers an optional update to Node.js 24 LTS. Prerelease versions are unverified. Below Node.js 22, update using the official Node.js download or your existing version manager, then restart the terminal and rerun setup. If more than one Codex executable is listed, verify that the first match is the intended installation. From the disposable project, open a fresh Codex conversation and ask it to run `Get-Location` with normal sandbox and approval settings. Stop if the command cannot run. Finding the CLI and printing a version do not establish that its Windows runtime works.

## 2. Configure and install in the disposable Windows profile

Use a disposable Windows machine or runner for native acceptance, since a separate profile or `CODEX_HOME` alone does not isolate Windows Task Scheduler. Use an owner PowerShell terminal outside Herdr with the normal execution policy. For release acceptance, pin the candidate SHA using the instructions in step 3 before installing. Create the disposable Git project at `C:\Work\MultiVision Demo` before running this example from the candidate checkout.

```powershell
.\multivision.cmd help
.\multivision.cmd project init demo 'C:\Work\MultiVision Demo'
.\multivision.cmd doctor
.\multivision.cmd preflight
npm.cmd test
.\multivision.cmd setup status
```

`project init` copies the checkout's role settings into a private organization file under `%LOCALAPPDATA%\HerdrSessionOrchestrator\setup` and registers the supplied project there. It preserves an existing private configuration. An explicit `HSO_CONFIG` continues to select its configured file. Leave the environment overrides unset for this walkthrough so the hooks, MCP process, dashboard and scheduler all discover the same configuration. Preflight checks the roster without starting Herdr or agents. Review any readiness issues before applying setup. The supported integration path in this candidate is Codex-only connect and disconnect. The standalone EXE has its own install, update, and uninstall commands. Do not use the older full CLI install/repair workflow: it requires a cleanup-task launcher not included in this candidate. Add `--json` to capture machine-readable output or `--text` to force the grouped report outside a terminal.

In a normal Windows owner dashboard, open **Settings > Connections > CLI connections & hooks**, then select **Check connections**. Review and confirm each change separately. The MultiVision Codex MCP and hooks use the same setup checks as the CLI below and do not require a registered project. Codex and OpenCode can also connect to Herdr through the setup wizard checks. OpenCode uses the Herdr plugin, not the Codex owner MCP or hooks. Checking configuration does not start agents or prove hooks ran.

Run `multivision.cmd setup connect` to preview the Codex MCP registration and the two session hooks, then `multivision.cmd setup connect --apply` to see the changes and press Y to apply. Press N or Enter to leave everything unchanged. This leaves broker rules and the cleanup task unchanged. An existing `herdr-session` entry is migrated only if MultiVision can verify it owns the exact registration. In Codex, review any new hooks before trusting them, verify that `codex mcp list` shows `multivision`, and start a fresh conversation.

The new setup commands do not run PowerShell script files. Codex invokes the existing Node hook through a built-in Windows launcher that also works under PowerShell, and the installer uses Windows Task Scheduler’s built-in command for mutations. It still uses built-in Windows PowerShell for read-only task metadata and access-control handling. Keep the machine’s normal policies. If these checks are blocked or the cleanup task name is already in use, stop rather than forcing setup.

Each apply prints the current plan, then prompts for its exact confirmation phrase. Cancel with Ctrl+C if you need to review further. Apply rechecks the plan and saves backups before changing integration files. If the task or a named entry refers to an existing installation, stop and verify its complete definition. Use a clean test profile or follow the existing installation's owner-reviewed rollback procedure before rerunning setup. Keep other Windows users' scheduled tasks intact.

Restart the disposable Codex client, review the hooks with `/hooks` and trust them if they match the plan. In a regular PowerShell window outside Herdr, run `.\multivision.cmd dashboard` and open the private local link it prints.

`setup status` inspects integration. `status <session-id>` still inspects a session. Use `task-index` and `task-report <task-id>` to locate persisted task reports.

For the private 1.4.1 CLI candidate, the owner can use `multivision task list [--json]` to discover exact saved task IDs, `multivision task status TASK_ID [--json]` to inspect recorded state and evidence, and `multivision session status SESSION_TAG [--json]` to inspect recorded blockers from a session tag. `multivision setup status` and `multivision setup blockers` give readable status and guidance in an interactive terminal. Add `--text` to force this format or `--json` to request machine-readable output; pipes and redirects retain the legacy JSON by default. These read-only diagnostics do not start native agents, retry work, stop processes or authorize removal. Recorded state is not proof of live execution, exit or correctness. Old commands remain supported. The new commands are not available in the published 1.3.6 build.

For local terminal diagnostics, `multivision connections --status [--json]` reports basic runtime and integration discovery without starting a dashboard or running a model. `multivision role-tests --status [--json]` reports recorded compatibility results for the local owner, not fresh runtime qualification. The existing `connections` and `role-tests` shortcuts open the corresponding dashboard view. Prefer one normal dashboard for day-to-day use; separately scoped project and preview dashboards remain supported. Appearance settings offer Indigo and Green palettes with independent light/dark/system preferences; the local owner can persist them even before registering a project.

Guided `multivision remove` can first offer a review of exact idle owned teams and enrolled dashboards, then request cooperative exit only if the user answers yes. If native exit, ownership or process inventory cannot be verified, close/review the original resources manually; the uninstall remains blocked until all original idle guards pass. Old dashboard instances and MCP processes without a current authenticated control receipt are not force-stopped. Herdr package removal and optional application data deletion remain distinct confirmations; checkout/project files are preserved.
The normal dashboard (`.\multivision.cmd dashboard`) creates private settings from the checkout on first launch if model overrides are enabled. It preserves all configured projects and roles, and never replaces existing private settings. You can still use `project init` to set up a single project explicitly. It can submit read-only tasks and save reviewed role settings. For a reviewed OpenCode Engineer edit on a Git project, use **Tasks → New task → Edit with OpenCode Engineer**. Select one to eight tracked files and review the proposed linked worktree and baseline. The dashboard creates the isolated checkout only after approval. The dashboard starts only the approved task and does not authorize shell, MCP, or QA for that edit. For an existing plain folder, use the no-Git flow from the local Codex chat described in [the MCP task guide](MCP-TASK-API.md).

In **Agent Management**, select an agent and choose a compatible model from AI Connections. The normal owner dashboard can manage this shared team before you register any project. The normal owner dashboard rechecks model availability before saving. Switching Engineer to a local model enables edits to explicitly approved tracked files; choosing a Codex model can restore its prior permissions. In Agents & Teams, create custom agents and teams, select an eligible Codex member as coordinator, and edit configured agents. Default Team members cannot be removed; disable the team instead. Custom agents can be removed only when no saved team or active task depends on them.

**Connections** shows runtime availability. Use `multivision connections [PROJECT]` to open Connections or `multivision role-tests [PROJECT]` to open Model compatibility. Both open a private dashboard without automatically launching a test. Use `multivision connections --status` for basic discovery or `multivision role-tests --status` for saved compatibility results. These read-only commands do not launch a dashboard or run new model tests.

In **Connections → Model compatibility**, expand **Test workspace**, refresh its status, and create the reviewed synthetic fixture if needed. Select a supported runtime and model, choose **Review compatibility test**, and confirm **Run approved compatibility test**. The four independent checks cover Read and report, Edit, Run checks (one fixed synthetic check) and Delegate and collect. During a running batch, **View live test** attaches to the exact verified temporary Herdr session when ready. Results and activity remain after verified cleanup. A blocked or unavailable capability is not a pass, and a successful test never grants additional project permissions or establishes general OpenCode coordinator support. See the [agent guide](AGENT-GUIDE.md#owner-approved-test-workspace) for workspace reset and native review, and [selective reset](AGENT-GUIDE.md#selective-reset-and-team-maintenance) for Diagnostics & maintenance.

AI Connections shows the last locally saved check after a restart. Saved model names are for reference only; click **Refresh all** in AI Connections or **Refresh models** in Agent Management to make currently reported models available for assignment.

MultiVision-managed Codex launches defer startup update checks. Update Codex separately between runs. Folder trust and command approvals still require the owner; MultiVision does not answer those prompts.

### Capability approvals and Auto-review

Open **Settings** and review the capability approval settings. New setup offers
Auto-review enabled by default for eligible task-scoped coordination, with
explicit owner confirmation. Existing installations retain their saved choices.
Turn it off to review coordination requests manually. Settings are pinned when
a task is accepted and do not authorize an existing task to do more.

Auto-review can approve supported coordination and newly reviewed initial
workflow reservations within the exact approved scope. New policy retries and
unreviewed changes require manual review. Previously accepted policies keep
their reviewed terms. Native runtime approvals, folder trust, shell checks,
sandbox rules and external MCP permissions remain independent; Auto-review
does not answer all native prompts or grant unrestricted access.

The preview dashboard (`.\multivision.cmd dashboard preview`) lets you inspect settings without editing them, and cannot submit tasks.

In the normal interactive bare `multivision` launcher, **Ctrl+C** asks **Do you want to continue the Herdr session? [Y/n]**. Press Enter or Y to close the dashboard and leave Herdr running, or N to request a verified safe server stop. An existing, active or uncertain Herdr server is kept. The explicit `multivision dashboard` command still uses its separate dashboard-only stop confirmation. On Windows, `multivision start` starts or reuses a background dashboard, `multivision status` lists its instances, and `multivision stop [INSTANCE_ID]` stops a verified instance. Stop offers to stop Herdr only if ownership and idleness are verified; a pre-existing Herdr server is kept. For an npm installation, use `multivision remove` rather than raw npm uninstall: it reviews MultiVision-owned Codex integration, optionally offers removal of a receipt-verified idle MultiVision-installed Herdr package, and keeps project data and independent native integrations. Close other MultiVision processes first. After the package is removed, the wizard asks Keep MultiVision application data? [Y/n]. Enter or Y retains the data. N opens a review of settings, task history, compatibility data, caches and diagnostic records. Type yes only to confirm permanent cleanup for a fresh installation. Stop Herdr before cleanup. Project folders, Git worktrees, checkout archives, user artifacts and unrecognized locations are preserved.

Neither mode asks for startup confirmation or manual enrollment. The normal dashboard lists your tasks across all projects and one-off folders. The plain command always opens the combined history, even with only one registered project, and still lets you manage agents. Use an explicit project key for task submission. Add a project key only to start a task (or to open project-scoped Preview), for example `.\multivision.cmd dashboard demo` or `.\multivision.cmd dashboard preview demo`. The launcher creates or reuses private, seven-day access for the selected project and mode. For scoped tasks, the dashboard uses your explicitly selected Herdr session or confirms the already running local endpoint. If it cannot confirm one, it stops before submitting the task. Don't share the link. The link is colored in supported terminals; `NO_COLOR=1` keeps it plain.

Existing clients can use `.\multivision.cmd dashboard --client` or `dashboard --allow-role-settings` with an explicitly configured `HSO_CLIENT_CREDENTIAL_FILE`.

### Show Herdr, hooks, and task startup
In the normal local Windows dashboard, **Show Herdr tab** can open the verified existing session even before a project is registered. If it is stopped, use **Configuration → Herdr settings → Start Herdr server**. This starts only the server. Closing the dashboard leaves it running. An access or focus error is not a reason to restart the server or change permissions.

In **Configuration → CLI & Hooks**, use **Check CLI hooks** to inspect MultiVision's Codex hooks and MCP registration separately from Herdr's integrations. Configured does not mean the hooks ran. Follow the preview instructions shown in the panel, then verify with a fresh CLI session.

If an earlier team holds a checkout, wait for pending work or review and end only the idle blocking team from its original owner chat. An empty task list alone does not prove that its agents exited. Retry only after exit is verified. Do not force-kill Herdr, delete state, or initialize Git to clear a checkout hold.

### Repair and rollback

```powershell
# To disconnect Codex after active work has finished
.\multivision.cmd setup disconnect
.\multivision.cmd setup disconnect --apply
.\multivision.cmd setup status
```

Disconnect removes only the verified MultiVision Codex entries and leaves unrelated Codex entries, broker rules, the cleanup task, and local projects unchanged. Close and reopen the test Codex client afterward. Full scheduler repair and removal are not covered by this walkthrough.

If apply fails, it attempts to restore the configuration files it already changed. Keep the reported backup directory. `plan.json` records each changed file's original and planned SHA-256, and the directory holds original contents for files that existed and an exported task XML for a task removed during uninstall. To recover an unrestored file, close clients that write it, verify its current hash with `Get-FileHash -Algorithm SHA256`, and restore the backup with `Copy-Item -LiteralPath` only if the current hash matches the planned hash. If the planned hash is null and the file is still absent, copy the original back. If the original hash is null, remove a newly created file only after its hash matches the plan. If the hash differs, preserve the newer file and review the changes before merging. To restore the exported task, review the XML, verify the task name is free and register it in the test profile with `Register-ScheduledTask -TaskName 'Herdr Session Orchestrator - Idle Cleanup' -TaskPath '\' -Xml (Get-Content -Raw -LiteralPath $taskBackup)`, where `$taskBackup` is the full path to `cleanup-task.xml`. Review the resulting task identity and action before allowing it to run.

## 3. Accept the exact release candidate

### Phase 5 lifecycle acceptance inventory

Use a disposable Windows profile or VM, a disposable project and a reviewed candidate. Record candidate identity and tool versions without recording credentials, tokens or transcripts. Existing automated fixtures cover plans, cancellation, stale and foreign definitions, failure restoration, scheduler simulation and direct hook input. They do not establish the native results below.

| Check | Native success evidence |
| --- | --- |
| Normal-user prerequisites | Intended Node, Codex and Herdr executables resolve, the project exists and the normal policy permits the required commands. Existing task and integration names are reviewed before changes. |
| Preview and install | Preview shows the expected resources. The owner confirms the exact current plan. Setup status identifies the resulting integrations. |
| Hook trust and execution | A fresh Codex session shows the expected SessionStart and SessionEnd hooks (on Windows, a PowerShell wrapper calls the installed Node and hook script) in `/hooks`. The owner reviews trust and observes both hooks execute with their expected session behavior. |
| MCP and runtime access | Codex reports the expected local MCP executable and tools in a signed-in disposable session. Separately verify the configured Codex and OpenCode runtime discovery and approved access where applicable. |
| Scheduler ownership | Inspect the real task action, working directory, principal, trigger and settings, then verify setup status recognizes its receipt. |
| Repair | Deliberately introduce one documented problem in the disposable installation, review the repair plan, confirm it and verify the intended resource is restored without duplicates. |
| Uninstall and preservation | Review and confirm removal, then verify hook, MCP, rule and task status. Compare unrelated synthetic hooks, MCP entries, credentials, project config, reports and worktrees with their pre-install state. |

Keep before/after observations and any backup paths in the disposable test environment. Record failures and stop for review if ownership is uncertain or normal policy blocks a step. Copilot remains deferred.

Use a separate test checkout. From the release PR or release checklist, copy the **full commit SHA** to test. Fetch, check out that exact commit in the test checkout, and record what Git reports before starting any live work:

```powershell
$candidate = '<full release-candidate SHA>'
git fetch origin
if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the release candidate' }
git switch --detach $candidate
if ($LASTEXITCODE -ne 0) { throw 'Could not select the release candidate' }
$actual = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -cne $candidate) { throw 'Wrong acceptance checkout' }
```

Do not switch to `feature/seamless-orchestration`. The old feature-branch acceptance procedure is historical and does not validate this release.

Use a fresh, disposable project and isolated Herdr session and data directories. Verify the test MCP server starts the pinned checkout's `src/mcp-server.cjs`; its submissions must launch the runner from that same checkout. The test dashboard must also come from that checkout. Check the test project allowlist and enrollment before submitting anything. Do not point a live Codex profile, enrollment, or running dashboard at the test checkout. Keep normal sandbox, file access, and approval controls enabled. Follow the [local MCP task API](MCP-TASK-API.md) for enrollment and task retrieval.

| Case | Expected evidence |
| --- | --- |
| Read-only README marker | The authorized project accepts one task, no files change, and the saved report contains the exact marker. Task API: `reported`; dashboard: **Report available**, not **Completed**. |
| Separately authorized QA fixture | Passing checks for the current assignment are corroborated by native execution evidence. Task API: `completed`; dashboard: **Completed**. A plain success message or a saved report does not count. |
| Separately authorized owner-approval fixture | A real approval is pending. The API reports `owner_action_required: true` and the dashboard shows **Needs Review**. Never answer or bypass the prompt just to make the test pass. |

For each case, compare the task API and refreshed dashboard and record the candidate SHA, test versions, expected and actual result, and what was not exercised. Keep credentials, transcripts, local paths, and runtime state out of review artifacts. If rolling back, revert the reviewed source change and preserve existing task reports and registry data.

### Task Workflow

Use **Recent** to follow current and unarchived tasks. **Archive task** moves a finished task to **Archived** without deleting its report or touching the team. Select it there and choose **Restore to Recent** to undo. Pending tasks cannot be archived. The composer starts a new task, while **Agent activity** separates milestones and recorded events from the last live check.

In **Dashboard** or **Task Workflow**, **Show Herdr tab** selects the existing Herdr tab in Windows Terminal. It can open a client for a verified, already-running Herdr server when no client is attached; it does not start a server or send terminal input. If the existing tab cannot be identified uniquely or Windows refuses the switch, select it yourself. MultiVision will not open a duplicate. The one-click path is verified for Herdr 0.9.5.


In **Settings**, run Doctor or Preflight without launching an agent. A project dashboard also offers an explicitly confirmed, read-only sample for eligible Codex roles. **Teams & Folders** shows one verified resource hierarchy with a shared **Refresh** control. **Review close** rechecks the exact workspace and preserves task history, reports, source files, and worktrees. Change Herdr terminal theme and notifications in Herdr Settings. MultiVision preferences only affect its own dashboard.

### Editing the current folder from Codex

Ask MultiVision to edit the files in your current folder. Review the folder and branch before approving. A clean registered checkout is edited directly by default. An already linked checkout stays in its current location. Ask for a separate worktree if you want one, then approve its exact path, branch and baseline.

For a small site with no commits or staged files, name every existing root file, for example `index.html`, `styles.css` and `script.js`. The Codex existing-file workflow requires a dedicated folder with at most eight approved regular files. It does not create a commit, run tests or create a worktree. If review detects unsupported contents, it stops and leaves your files in place.

### Reviewed owner cleanup

In Configuration → Teams & Folders, expand Herdr sessions to see their workspaces and agents. A shared Refresh updates the hierarchy; it also refreshes while the panel is visible. Stopped sessions and confirmed absent workspaces are hidden. Unverified records remain under Needs review. Bulk close defaults to managed workspaces with explicit native opt-in. Review an individual target or selected bulk scope; if agents must exit, confirm that separately and re-review the workspace only after verified exit. Active or uncertain agents are retained. An empty verified Herdr session can be stopped through its separate review without deleting persistent session records. If native client identity or terminal focus cannot be verified, use the existing terminal; MultiVision will not guess a tab or attach a duplicate.

Remove from Tasks and Remove all move eligible finished tasks into Archived, retaining reports and recovery evidence; these do not delete project files or active task records.

### Additional owner recovery diagnostics (private 1.3.7 development)

The read-only `multivision setup blockers` may list observed process IDs and reason codes, plus uniquely indexed owner task IDs. A path match is not proof of process ownership; an unreadable command line remains unverified. Do not terminate arbitrary processes based on these IDs. If the original admitting process has exited and a first read-only task is recorded as a valid blocked, never-started admission with no native runner or allocated team, `multivision reconcile-task TASK_ID` reviews the exact task in an interactive local owner terminal outside Herdr. Type `CANCEL TASK_ID` only after inspecting the preview. The action retains task history and artifacts; it neither deletes data nor stops agents. Running, ambiguous, foreign, edited, reviewed-workflow or changed records stay protected. Use normal owner review for other cases. The diagnostic is a snapshot, not authorization for removal; all removal guards are rechecked. This command is not available in the published 1.3.6 build.

### Detached owner dashboard (private Windows development candidate)

From a normal interactive terminal outside Herdr (without custom data/config overrides):

```powershell
multivision start
multivision status
multivision status --json
multivision connections
multivision stop
```

`start` returns the private loopback URL and leaves the dashboard running when the launcher exits. It starts Herdr only for a normal dashboard when the existing verified server is unavailable to reuse; it does not start a task or model. Keep the private URL confidential. A repeated start reuses the exact verified owner/project/mode scope; `dashboard`, `connections`, and `role-tests` can reopen that scope and the appropriate view instead of starting another foreground instance. `start PROJECT` and `start preview PROJECT` have independent credentials and instance IDs. For troubleshooting, `dashboard --foreground [PROJECT]` keeps the old foreground workflow. Bare `multivision` is unchanged.

`status [--json]` does not launch anything and never displays the browser credential; the existing `status SESSION_ID` still inspects the named session. If there is more than one instance, use its exact ID from status: `multivision stop INSTANCE_ID`. The stop review asks whether to stop the launcher-owned Herdr server as well (default No, keep Herdr). Active tasks, pending approvals, unverified work or changed ownership can refuse shutdown. Herdr is kept unless its exact native identity, idle state and no other consumer can be verified. A requested stop, stale receipt or timeout is not proof of exit; review status and the original terminal/Herdr workspace before further action. Do not force-kill arbitrary processes.

This additive local candidate is Windows-specific. Detached mode on Linux, the native Herdr stop path and survival of a real user's terminal closure require separate acceptance; no new system service or auto-start on login is installed.
