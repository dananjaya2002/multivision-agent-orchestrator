# Configure and operate a MultiVision team

Start with the [Windows quickstart](WINDOWS-QUICKSTART.md), then review the [local task API](MCP-TASK-API.md) and [runtime capabilities](MULTI-HARNESS.md).

## Roles and launch settings

The organization config defines projects and roles. With `ceoFirst` enabled, a task starts or reuses the CEO first. The CEO requests specialists as needed. A CEO-only task does not need a specialist, and the owner-configured concurrent specialist limit (default 2, range 1–8) is global across managed owner sessions, with the coordinator separate. Change it in Preferences; new allocations obey it immediately and lowering it does not terminate existing workers or revoke their reservations.

Configure a role's runtime, model, effort, and instruction file under `roles/`. Review local runtime availability before expecting a role to run. Settings apply to newly launched agents rather than silently restarting existing ones. In **Agents & teams**, open a configured agent and save its Custom instructions (maximum 1,600 characters). They are separate from the read-only core instructions and from each task objective, and apply only within approved capabilities and native permissions. Finish active tasks and release the agent before saving; the next launch uses the new instructions and does not resume an older instruction context. Clear the field to restore the core-only behavior. Existing reusable agent settings are shared by every team using that agent; older linked plan descriptions are selection hints, not separate runtime instructions.

For Codex, explicit role MCP overrides apply to that launch. Tool selection is not a sandbox and doesn’t authorize file changes. The CEO's narrow broker is bound to the active task and verified managed pane. Ordinary agent approvals still apply.

## Approval, evidence and recovery

Inspect a checkout before approving work on it. Registered project edits and linked worktree creation require explicit owner approval; the checkout and starting commit must match the reviewed scope. The [local task API](MCP-TASK-API.md) documents the narrowly scoped current-folder flows. An inspection task doesn't permit edits, and a previous task approval doesn't authorize the next one.

At capacity, only a verified, settled specialist with a retrieved report can be replaced. Busy, blocked, unmatched or uncertain workers stay in place. Don't resend an assignment solely because an interface hasn't responded; inspect the current task status first.

The normal local owner dashboard checks for idle managed specialists roughly once a minute while running. The configured idle timeout is measured conservatively from the last settled task and specialist use. Active tasks and pending approvals are protected; coordinator sessions and unrelated native agents are not stopped by this periodic check. See Preferences → Idle cleanup for the last result. Closing the dashboard stops periodic scheduling; the npm build does not install a Windows scheduled cleanup task.

An accepted background task isn't cancelled by closing the dashboard. Review status and reports from an authenticated owner connection. A claim from an agent isn't proof of execution: see the [evidence guide](EVIDENCE-VERIFICATION.md). If an approval or ownership check fails, have the owner review the exact action rather than changing broad permissions or bypassing the sandbox.
## Capability-based configuration (1.0.3 migration)

Use a capability to describe a requirement rather than a job title. An agent's name and instructions describe the work; the permission profile and accepted task scope decide what the agent may do. Model verification is a separate decision.

| Capability | Required proof for the corresponding diagnostic |
| --- | --- |
| Read & report | Return the expected report from approved input; no edits. A text-only prompt does not prove a file read. |
| Edit files | Verified native edit of the exact approved fixture and the expected diff. File creation and broad edits need their own scope. |
| Run checks | Verified invocation and result of an approved check. A fixed fixture check does not authorize arbitrary shell commands. |
| Delegate & collect | A real assigned worker, its actual report, and a verified coordinator result. Text-only delegation does not prove file access. |

The primary capability view shows one managed orchestration check for each capability: managed worker for read, edit and run checks, and managed coordinator for delegation. Open Advanced Diagnostics to inspect independent direct model checks. An unavailable managed path has no runnable implementation; this is not a failed test. Distinguish direct model diagnostics, managed worker diagnostics, and managed coordinator diagnostics. Tests are meaningful only for the actual runtime, model, tested settings and scenario. A successful direct diagnostic does not establish that the same model is eligible for managed dispatch. A failed latest attempt does not erase a prior pass, nor is a prior pass a guarantee of a later run. Changes to a relevant execution contract require retesting.

### Owner-approved test workspace

Open Capability Checks and choose **Create Test Workspace**. Review the exact dedicated path and the two synthetic files (`probe.txt` and `check-fixture.cjs`) before confirming. No existing project, Git initialization, package install or runtime trust decision is included. The workspace status describes approved fixture ownership, not the native runtime's readiness.

Select **Open native review terminal** to open the connected Codex or OpenCode CLI in that exact approved folder using its normal native settings. No managed task is sent. If the runtime asks to trust the folder or approve an operation, the owner decides in that terminal. The separate **Go to terminal** action appears only when an existing managed task is positively verified to be blocked in its own terminal. A missing or expired binding cannot focus another terminal. Unverified managed capabilities remain unavailable until their actual scoped handoff and evidence are supported.

Select one candidate runtime and model and click **Run compatibility test**. Review the selected model, synthetic workspace, temporary team and task-local Routine approval profile. The run scores Read and report, Edit, Run checks and Delegate and collect separately. Temporarily use the same selected model for coordinator and specialist, one specialist at a time; the installed roster is unchanged. Both reviewed runtimes use separate disposable fixture copies for Edit and fixed QA, so QA does not depend on a previous Edit pass. Fixed QA checks the approved predicate through a scoped native tool, not arbitrary shell execution. Codex and OpenCode each have their own exact native Edit and fixed-check evidence path. The test never certifies a native capability merely because the model was detected or a mock passed. A native runtime permission/trust prompt results in Blocked, not automatic approval. After verified shutdown, keep the compact per-capability results and remove only verified disposable app-owned scratch; if ownership or stop cannot be verified, retain the scratch for review. No normal native history is deleted.
Direct runtime diagnostics remain independent from shared managed results. Legacy private Codex preparation was used by the earlier separate read/delegation diagnostic; the shared run uses the existing native account without modifying the normal Codex home. A native receipt and verified worker exit are required before each pass.

Teams are reusable collections of agents. A task-handling team may use a coordinator, an engineer, and a reviewer; a video team could use a producer and caption reviewer; a 3D team could have a modeler and scene reviewer. Names alone do not confer abilities. External applications such as video and 3D editors need separate tool-specific integration and permission checks; the text file diagnostic does not cover them.

Migration boundary: the broker still owns a dedicated internal coordinator slot (formerly CEO), its owned pane/workspace and the active task. A display name is not an authorization or routing key. New current-directory tasks can select a saved delegating team whose members link to existing configured native agents with matching model and capabilities. Use the team's stable ID; the task pins the member identities and assigned capabilities. The coordinator chooses an eligible writer, reader or independent verifier by capability, not by name. Older accepted tasks retain their original routing and settings. Unlinked agent templates remain planning-only. A separately selected, reviewed native Codex solo editor can execute a directory task without a coordinator; OpenCode solo execution is not supported. An independent checker is optional unless the requested work requires verification.

The initial reviewed team-run flow accepts a supplied-text brief in a registered project and requires an existing explicitly linked Codex coordinator and one or two read-only specialists. It rechecks the exact managed model evidence, current role permissions, team revision and reviewed brief before creating a task. This is a Standard-profile, read-only coordination pilot, not a new general file-edit, shell, OpenCode managed QA, video-editing or 3D execution path. Team plans with other models or capabilities remain editable as plans until their matching runtime and permission paths are implemented and verified. No model diagnostic itself approves a live assignment.

Never grant more filesystem, shell or MCP permissions solely because a compatibility test passed. Changing the required capabilities does not authorize an existing task to widen its scope.

MultiVision coordinates agents and preserves the runtime's native sandbox boundary. It does not configure the Windows sandbox implementation, provision sandbox accounts, or automatically trust projects. If a native runtime requires its own setup or owner trust before a managed diagnostic can start, report that prerequisite and do not mark the capability Passed. Owner-reviewed per-task scope remains separate from native runtime setup.


### Starter team templates

Open **Settings → Preferences → Team templates**. **Development Team** pairs a coordinator with one editor. **Engineering QA Team** adds an independent checker. **Product Delivery Team** uses two writers and an independent checker, preferring a reviewed Codex and OpenCode mix when available. Check the agents and models on the card, then choose **Add team** and confirm. The resulting named team appears in Agent Management and can be used by name in a current-directory request. This reuses existing configured agents and their capabilities; it does not create model connections, grant permissions, duplicate agents or start a task. If a required capability is missing, configure a supported agent first. To use OpenCode for documentation, assign the reviewed Edit-capable OpenCode model to the documentation agent before creating or updating the team.