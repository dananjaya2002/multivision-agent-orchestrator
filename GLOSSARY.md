# MultiVision glossary (draft)
This is a design vocabulary, not a schema migration. Existing stored names and current CLI/MCP statuses remain stable in 1.1.0.

- **Run:** proposed future logical orchestration envelope with a goal, owner, project/team snapshot, correlation ID and deadline. Currently the session and its task records provide this behavior in part; do not rename current session IDs or invent new persisted run records in 1.1.0.
- **Session:** current native/parent-conversation coordination context recorded by MultiVision. May own workers and multiple historical tasks; distinct from a run and from a Herdr process.
- **Task:** one owner-authorized work item, mode, scope, exact checkout and chosen capability/team plan. Task state expresses execution outcome, never proof of worker exit.
- **Task scope:** approved file/change/test/delegation boundaries and evidence requirements. Goal text cannot grant permissions.
- **Coordinator:** the selected eligible agent controlling delegation for a task. A designation with capability requirements, not a hard-coded job title.
- **Specialist:** a selected agent fulfilling an authorized required capability. Native runtime and model are independently bound to the approved task.
- **Capability:** demonstrated operation (read/report, edit, run approved checks, delegate/collect) supported by verified runtime/model/approval profile; not inferred from an agent's display name.
- **Assignment:** authorization to a selected worker for an exact subtask. The current assignment ID ties result evidence, role/harness and checkout together.
- **Dispatch attempt:** explicit attempt to deliver the task/assignment to a native runtime; identity and acknowledgement must be tracked separately from whether the model later finished. Pending/unknown cannot be treated as rejected or safe to replay.
- **Resource:** verified native workspace, pane, process or runtime session with exact ownership and lifecycle. Exited and released require independent evidence.
- **Decision gate:** owner approval, scoped continuation, or independent evidence/QA requirement. Authorization and verification are different kinds of gates; a QA report that found bugs may be a completed assignment but a failed task gate.
- **Receipt:** recorded acknowledgement or evidence bound to an exact request/attempt. Durable caller+request receipts for idempotent acceptance are a 1.2 proposal, not a current guarantee of exactly-once native execution.
- **Checkpoint:** verified checkout identity and content/index fingerprint, used to bind evidence and protect approved changes; not a sandbox.
- **Report:** saved structured result/evidence reference. Agent self-report is insufficient to claim independent check passed.
- **Reconciliation:** compare persisted intended resource/task state with current exact native observations and settle only when evidence supports it; unresolved cases require attention, not blind retry.
- **Repository:** persistence interface owning reads/transactions/writes of orchestration state. JSON remains current storage; no database requirement for 1.1.- **Workflow plan:** reviewed, immutable directed dependency graph within an existing owner-authorized task. It cannot enlarge the task scope or replace native permission checks.
- **Workflow step:** required bounded capability-bound work item within a workflow plan, independent of a static agent title. Its dependency must be fulfilled by verified success, not simply a running or idle native pane.
- **Step attempt:** one persisted attempt linking a workflow step to the exact selected specialist, native assignment, dispatch and evidence receipts. A later attempt never erases the earlier one.
