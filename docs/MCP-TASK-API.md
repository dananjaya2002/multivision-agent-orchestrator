# MultiVision

MultiVision exposes local task tools over stdio. The dashboard HTTP interface is separate. The Codex registration is `multivision` and the submit tool is `multivision`. The server still accepts `herdr_orchestrate` for existing clients that call it directly, but it is no longer advertised. If your existing Codex registration still shows `herdr-session`, preview setup repair before migrating it. Ask the server for `tools/list` to see which tools your client may use.

## Authorization

- **Codex with SessionStart:** use the session ID and private capability provided by the hook for that exact conversation. Never copy the capability to a different conversation or into examples, logs, or issues.
- **Enrolled local client:** follow [client enrollment](CLIENT-ADAPTERS.md). Set the server process's `HSO_CLIENT_CREDENTIAL_FILE` to the absolute credential-file path. Omit `session_id` and `session_token` from tool inputs. A read profile can inspect its enrolled project; submit and edit profiles can submit only within their access bounds. Neither profile replaces explicit owner intent for each task.

## Submit, check, and retrieve

| Tool | Main inputs | What it does |
| --- | --- | --- |
| `multivision` | `project_key`, `goal`, and, for enrolled clients, explicit `allow_file_edits` and `task_scope` | Submits one bounded task and returns its ID. Acceptance is not completion. |
| `herdr_task_status` | `task_id` | Returns task progress, milestones, and blockers. Optional `include_live` requests one observation; it does not launch agents. |
| `herdr_task_report` | `task_id` | Reads the accessible saved report. The report and its limitations are evidence; an idle agent alone is not. |
| `herdr_tasks_list` | Optional `project_key`, `status`, `limit` | Finds accessible task history for recovery or later retrieval. |

Example `multivision` arguments for an enrolled **submit** client (replace `demo` with its enrolled project key):

```json
{
  "project_key": "demo",
  "goal": "Read only README.md in the disposable project and report the exact acceptance marker. Do not change files.",
  "allow_file_edits": false,
  "task_scope": {
    "implementation": false,
    "testing": false
  }
}
```

Keep the returned task ID. Pass `{"task_id":"<returned ID>"}` to `herdr_task_status`, and then to `herdr_task_report` once a report is available. Do not blindly resubmit after a client timeout: first check task history for an accepted task. When access is refused, verify the client enrollment, project key, and requested operation rather than widening permissions. Closing the MCP client does not cancel accepted work or wake the original conversation when output is ready.

### Returning to the original Codex task after team cleanup

Closing or recovering a managed team does not mean the owner chat ended. The still-connected MCP transport that accepted an exact task can read that task's persisted status or report after the team ends, using the same private SessionStart capability. This read-only exception never authorizes other history, reopens the team, launches agents, observes a retired roster, or permits cancellation or retries. A genuinely ended owner chat, lost MCP connection, or changed registration requires a fresh/resumed authenticated Codex conversation or the local owner dashboard. Do not resend the task or share credentials.

## Task outcomes

- `completed`: no unmet scope gates, and the current required QA checks have corroborated passing execution evidence.
- `reported`: an owned report exists without a verified QA pass. This is normal for a read-only scope that excludes testing. Older `needs_review` records retain their original API state.
- `owner_action_required: true`: the dashboard displays **Needs Review** while the task is awaiting an owner approval. This flag does not grant or bypass approval.
- `incomplete`, `needs_attention`, `failed`, and `cancelled` remain distinct from success.

Saved Markdown captures a snapshot during report collection. Use task status (also returned by the report tool) for the final persisted outcome.

For a read-only task with no edits or testing authorized, MultiVision stores task output in its private data directory. Use the selected project folder as-is: no Git setup, new worktree, or `/.multivision-artifacts/` rule is needed. Existing edit and testing safeguards are unchanged.

## How to verify a release candidate

On a clean Windows checkout with a disposable project, verify CLI startup and a harmless command with normal approvals, run `npm.cmd test`, then explicitly authorize one read-only end-to-end task. Confirm the task ID, correct project, expected marker in the saved report, and matching dashboard status after refresh. Use mock/offline tests for failure and access-control cases; report live checks separately. Do not use a local-model catalog entry as evidence that a Herdr role can execute with that model.

## Editing from the current Codex checkout

If this chat opened in a clean linked worktree of a registered project, call `multivision_review_current_checkout` before asking for edit approval. It gets the checkout and commit from the authenticated SessionStart directory. Show the owner the folder and branch; after they approve the edit, pass the returned `task_workspace` to `multivision` unchanged. The owner does not need to copy a path or SHA. The preview never writes or launches an agent. For edits without a linked worktree, explicitly request `edit_in_place: true` in the preview. This is limited to the current registered Git project root, clean of tracked, untracked, or ignored changes, using Codex workers only. Confirm that the current folder will change before submitting the returned `task_workspace`; it keeps the branch and baseline checks. Output lives in MultiVision's private data directory. For a new empty folder, register it from that folder using `setup register-folder KEY --apply`. This does not install or initialize Git. Then ask MultiVision to create the exact new root files. It sets `edit_in_place: true` and `new_files` in the preview and asks for approval. The initial mode uses only Codex Engineer, does not run tests, and refuses nonempty folders or unexpected output.

### Normal directory-level implementation handoff

For explicit implementation work in the current ordinary non-Git folder or an existing clean local Git root, use
`multivision_work_here` from a local Codex chat. The native approval names the current folder and, if selected, the team; it does not repeat the objective or require a file list. Use `multivision_list_teams` to find the exact team ID when the owner selects a saved team, then provide optional `team_id` with the request. Pass explicit member IDs in `required_roles` for that team. For a named solo editor, use the exact `solo_agent_id` from `solo_agents` without `team_id` or `required_roles`. Solo implementation requires an opted-in native Codex editor with a pinned model. It starts one managed worker without a coordinator or checker. Stop on missing, ambiguous, unavailable or nonmember selections. Do not choose a different team implicitly. The coordinator requests eligible members by stable agent ID and capability, collects reports from requested specialists, and can request an independent verifier when relevant. Existing Git root work keeps the approved branch and index unchanged; a dirty or nested checkout is refused. The older registered-project review flow remains available for explicit worktree requests. No predeclared filename or small-edit mode is required. The older exact-file tools (multivision_edit_here and multivision_create_here) are retained only for explicit legacy callers; do not select them for ordinary implementation.

The native runtime remains responsible for actual permissions. In particular,
New directory approvals permit ordinary native reads, creation and edits inside the assigned Edit-capable agent's approved non-Git directory. Older approvals keep their original native prompts. Sensitive environment-file prompts, external-directory denial and shell restrictions remain; Routine never answers native prompts on the owner's behalf. A read-and-report agent can draft
documentation; an edit-capable agent must save it. The directory evidence audit
checks actual file hashes and native edit/write receipts. Native context compaction is informational, not a completion requirement; the full approved assignment evidence must still be available. Large normal tasks have a bounded evidence export for resource safety, rather than a one-file or small tool-call limit. Unexpected deletions,
links, changes outside the verified evidence, or unavailable native approval
must not be reported as a successful implementation. No live acceptance is
implied by a synthetic compatibility result. Existing Git checkout and narrow
diagnostic workflows remain separately supported.

Agent editing supports independently selected capabilities for eligible native Codex specialists. Additional capabilities apply only to new approved directory-work tasks. The selected team is pinned with stable agent IDs, runtime/model and capability settings; its coordinator requests members by capability rather than mandatory Engineer or QA names. Each assignment records the agent and execution purpose. A writer changing the checkpoint invalidates the earlier verification; delegate a fresh check and retain both writer reports. Named teams must currently link to existing reviewed runtime agents with matching capabilities. The internal coordinator slot is preserved for backwards compatibility. OpenCode editors can use the reviewed non-Git directory file lane after matching capability verification; general OpenCode project-shell checks, arbitrary coordinator permissions and unlinked agent plans remain unavailable. Native sandbox boundaries and existing owner approvals remain authoritative.


### Specialist reporting (next version)
Fresh directory workers may use the launch-local report-only tool to submit the current assignment ID, outcome, handover requests, and actual QA command claims. It does not authorize work, run commands, change files, or settle a task. MultiVision verifies the native receipt in the exact owned session and assignment, then verifies actual file/check/exit evidence as before. The report tool is not installed into the owner's global MCP configuration. Existing workers can still use the historical footer. Native final text and audit captures are retained; the owner dashboard presents structured results in readable form. Native live acceptance is required before release.

### Ordinary directory workflow (coordinator report policy)
For new owner-approved directory tasks, the broker collects the actual current native assignment report, records its origin and retains the history. The coordinator judges the requested deliverables, chooses matching specialists by capability, and requests additional review or corrections if useful. Native command receipts are corroboration when available, not proof of product quality. Later edits preserve the earlier check as historical; do not claim the final work was independently verified without an appropriate new check. Dedicated capability diagnostics and explicit file-scoped operations still use strict fixture evidence. Native sandbox, project identity, assignment ownership, bounded retries and verified worker exits are unchanged.
\nFor ordinary directory teams, specialist calls use the pinned agent ID (display names can change). A worker report can recommend either an exact requested_agent_id or a requested_capability (read, edit, test); the coordinator selects the eligible target_agent_id when accepting. For completed corrective work, pass the exact completed_assignment_id and target_agent_id rather than guessing from the latest successful assignment. These records grant no new permissions.\n
### Scoped coordinator wait (ordinary Codex directory teams)

After dispatch, use the stable team agent ID and exact assignment ID returned by the broker. Call `wait_for_worker` with `role` (the agent ID), `assignment_id`, and optionally the latest `revision`. It returns compact assignment state on a meaningful change or explicitly `wait_outcome: "unchanged"` after a bounded wait (up to 60 seconds, shortened by the task deadline). Reuse the returned revision when continuing. `report_ready` means collect the report once; an idle pane alone is not a report. A blocked, invalidated or changed identity requires inspection, not redispatch. Cancelling the wait or disconnecting does not cancel the worker or task. Routine approves this read-only tool for ordinary directory coordinators; native approvals remain unchanged. Legacy and fixed OpenCode CEO lanes retain their existing status tools.

### Capability-driven directory teams (private 1.5.0 roadmap candidate)

Team membership is based on configured stable agent IDs, instructions, runtime, model and capabilities. A selected supported Codex coordinator may have any configured identifier; the internal transport alias does not require an agent named CEO, and a delivery team need not include named Engineer or QA agents. Saved-team discovery returns `supported_directory_route` (delivery compatibility) and `supported_read_only_route` (inspection compatibility). These fields do not certify live execution.

- For explicitly requested inspection or research, call `multivision_work_here` with the usual authenticated owner-session inputs, the selected `team_id`, optional exact `required_roles` member IDs, and `read_only: true`. The initial route admits pure-read Codex specialists and a coordinator, excludes writers/checkers, and shows the objective, current folder and eligible readers in the native approval. It does not authorize edits, tests, Git initialization, solo/structured-workflow execution, or project-local artifact creation. Findings are collected in private report storage. Omit the flag for normal delivery; do not infer editing permission from a research request. Contents of a mutable directory are not a frozen snapshot.
- For delivery in `multivision_work_here` or `multivision_workflow_here`, the optional `verification` field accepts `"none"` (explicitly exclude independent checks, including from edit-capable agents) or `"required"` (require an eligible independent verifier after the editor report and a fresh verification report after further edits). Omission preserves the previous optional checking behavior; explicit required member IDs still have their existing meaning. If no independent verifier is eligible, the required request fails before owner approval. Multiple eligible verifiers may be chosen by the coordinator via stable ID. Structured graph plans must include the required test step after edits and continue to enforce actual workflow evidence gates. An ordinary qualitative verifier report does not imply that shell checks ran or passed; native command verification and runtime approvals remain separate.
- Recommendations identify an eligible member by actual pinned assignment purpose, not a display name or an unrelated extra declared capability. The owner-reviewed scope cannot be expanded by a report. Preserve the existing registered-project and fixed diagnostic routes for older clients and historical records.

These routes are verified in offline Windows fixtures. Live owner-assisted and Linux acceptance remain separate pending gates; do not treat compatibility labels as actual execution proof.