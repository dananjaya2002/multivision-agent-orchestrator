# Multi-harness integration (Phase 7)

Phase 7 adds the opt-in OpenCode V1 adapter while Codex remains the default.
Existing installations do not change their configured harnesses. The adapter
is a source integration, not proof of live support for a particular installed
Herdr/OpenCode version.

## Run a local model manually

In a regular terminal outside Herdr, run these commands from the directory whose
OpenCode configuration you want to use:

- `multivision.cmd local-ai status` checks OpenCode and counts available local models.
- `multivision.cmd local-ai models` lists models reported by configured loopback providers.
- `multivision.cmd local-ai run [MODEL]` opens standalone OpenCode with a reported model.
  Omit the model to choose from a numbered list. This uses your normal OpenCode
  permissions and does not start a managed agent.

To start an existing, owner-reviewed Docker Compose model service, use
`multivision.cmd local-ai start COMPOSE_FILE SERVICE` with an absolute Compose path
in quotes. Add `--apply` and confirm to start it. You can set
`MULTIVISION_LOCAL_AI_COMPOSE_FILE` and `MULTIVISION_LOCAL_AI_SERVICE` in your own
environment instead of passing both arguments. This command requires a local
Docker engine. It does not build, pull or create containers.

Windows discovery works with a native executable on PATH or the installed npm
package beside its launcher. Standalone detection does not prove managed
agent support. MultiVision still requires a compatible OpenCode v1 version
and owner-reviewed permissions for Herdr-managed sessions.

For a side-by-side OpenCode 2.5.0 standalone test, use `--opencode FILE` with the
reviewed portable executable and `--profile DIR` with a separate, existing directory.
Put the V2 configuration in `DIR/config/opencode/opencode.json`. MultiVision
starts V2 mini mode with a private server and the selected model. It does not
replace V1, use the regular V1 profile, or launch a Herdr worker. Newer
Herdr integrations include V2 TUI hooks, but MultiVision does not enable
managed V2 until the exact pane and native session, permissions, and report
handoff pass a live pilot. To inspect one session from the isolated profile,
run `multivision.cmd local-ai verify-session SESSION --opencode FILE --profile DIR`.
It validates the V2.5.0 export's session ID and folder without printing
transcript contents. It cannot establish managed task completion.

## Supported boundary

- Herdr continues to manage owned terminal agents; use its native OpenCode
  kind and compatible OpenCode integration plugin so the agent roster exposes
  the exact native ses_ session ID.
- OpenCode V1 1.18.29 or newer V1 is the initially supported export contract.
  V2 and unsupported exports fail closed.
- Configure an explicitly reviewed managed OpenCode agent named
  herdr-managed with an explicit provider/model ID. Set role harness to
  opencode, opencodeReviewed to true, appsEnabled to false, and no enabled
  managed MCP connectors. Do not set this acknowledgment flag without reviewing
  the actual native permissions, provider configuration and integration plugin.
- OpenCode does not inherit Codex's workspace sandbox. Its native tool
  permissions are a separate owner-reviewed boundary. Configure file,
  command, subagent, MCP and external-directory permissions accordingly.
  There is no automatic permissions change or OS-level isolation claim.
- Multi-harness work requires explicit task_scope. The registered harness
  plan cannot silently change mid-task. The same process and native session
  must own each report and graceful exit. The global specialist limit is two.
- OpenCode QA is not supported. Testing-enabled tasks must have Codex QA.
  Inspection and implementation-only tasks can use OpenCode without starting
  Codex if their configured/required roles permit it. Report testing excluded
  rather than passed. Do not waive testing on normal implementation without
  explicit owner authorization.

Example role configuration, to adapt only after live acceptance:

```json
{
  "role": "cto",
  "harness": "opencode",
  "model": "provider/model",
  "effort": "low",
  "instructions": "cto.md",
  "opencodeReviewed": true,
  "appsEnabled": false,
  "mcpServers": {"playwright": false}
}
```

The provider/model is a placeholder; obtain a real configured provider model.
The effort field is retained for config compatibility, not mapped to OpenCode
reasoning settings in this version. Neither provider costs nor usage are inferred.

## Evidence and recovery

OpenCode export is a fixed local read operation against the exact session ID
advertised by the owned Herdr agent. Require matching canonical project
directory, exact unique prompt hash, assistant parent turn, configured managed
agent/model, completed final text and unchanged live identity. Initialization
must have a genuine native acknowledgment. Do not substitute terminal-only
claims or reuse another session's report. Reports establish provenance, not
independent correctness or command execution. Full native exports are not
persisted; bounded report captures and hashes remain in task evidence.

On Windows, a fresh OpenCode pane starts with one fixed prompt that asks
for a short reply without tools. No task content is included. Herdr waits
for the owned pane to advertise a valid native session ID and become idle
or done, then verifies the separate role acknowledgment as before. If
bootstrap is blocked or times out, inspect the owned pane rather than
resending the prompt or changing permissions.

OpenCode prompt comparison normalizes CRLF to LF and allows a single
transport-added trailing ASCII space. Other byte differences, multiple
matching turns and mismatched session identities still fail verification.
Report checksums continue to cover the original bytes.

Native cross-harness resume is not supported. OpenCode starts fresh after
verified exit; reuse a still-owned live session only when its identity and
settings match. Do not automatically dismiss approvals or recover an
uncertain startup by sending exit; inspect manually. Release capacity only
after existing foreground-shell verification. Codex legacy context remains
subject to the existing exact settings and role-instruction fingerprint;
updated CEO instructions can require a fresh context.

## Acceptance

Run npm test on Windows and Ubuntu. Offline fixtures exercise actual core
flows with a mock Herdr CLI and synthetic OpenCode V1 exports, not real
provider calls. Before installation, review the actual Herdr OpenCode plugin,
native session identity payload, installed binary, export message schema,
permission prompts and graceful exit on Windows. Use a disposable checkout;
test missing identity, rejected permission, successful report retrieval,
mixed-team capacity and release, and a Codex-free inspection. Unsupported
native evidence must remain a blocker. Do not change installed config,
credentials, hooks, approvals or subscriptions automatically.

OpenCode command execution corroboration, native session resume, broader
provider support and usage accounting remain future capabilities.
