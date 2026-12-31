# Execution evidence and targeted retries

New authenticated owner-scoped
tasks use evidenceSchema 1. Historical scoped tasks and legacy tasks retain
their previous contract; their older reports are not retrospectively verified.

## Verification boundary

QA must report the actual command strings and integer exit codes in execution
order. The CEO broker captures the owned QA report and checkout, and the
Codex-native adapter correlates its exact session UUID, initialization marker,
assignment ID, turn, shell function call and native completion event. The final
structured report must agree. Unsupported, absent, incomplete, duplicate or
contradictory records do not pass. Identical legacy and typed mirrors of one
execution are counted once. Codex code-mode commands are also supported when native command items are inside a completed, matching tool call and output in the exact owned thread and turn, with a recognized argv wrapper, resolved approved directory, unique item identity and actual exit status. MultiVision never evaluates the tool input or trusts printed exit-code text. Receipt hashes and observed exit codes are stored
with the assignment and checkout; report captures have unique immutable names.

This is corroboration of a reported command, not proof of test coverage,
correctness, trustworthy subprocess output or an independent rerun. It relies
on the integrity of the local harness log and owner registry, not a new OS
security boundary. Exact simple argv and explicitly recognized shell wrappers
are supported; other command representations and non-shell/browser tool events
are not yet supported. The adapter's native schemas must be validated with the
actual installed Codex version on Windows. No automatic shell replay or
privilege/approval changes are introduced. Native event evidence is local;
do not commit actual logs or secrets.

## Retry workflow

After retrieving a settled failed or unverified report, the CEO can use the
same reviewed absolute broker path:

```powershell
node <broker-path> list
node <broker-path> read qa
node <broker-path> retry qa "Repeat the authorized check and report observed results"
```

This creates a new bounded assignment on the same owned worker. Maximum two
targeted retries per role per task and 64 total recorded attempts. Required
assistance must be resolved, owner approval and checkout identity retained,
and the worker must be settled and interactive. Never retry a pending approval
or uncertain dispatch. Normal Codex command approvals apply. A QA failure may
require an Engineer follow-up instead of retrying an unchanged test; Engineer
revisions invalidate current QA evidence and require fresh QA. Previously saved
reports and attempt receipts remain accessible. Retain failed/unverified QA
rather than release it early. If the limit is exhausted or native evidence is
unsupported, stop and report the owner decision needed.

The owner may continue eligible incomplete tasks with the existing authenticated
continuation mechanism. Missing or altered attempt reports prevent normal
settlement. No restart of the entire team is required for a bounded retry.

## Validation

Run npm test on Windows and Ubuntu. Offline tests generate synthetic native
events and use the existing mock Herdr CLI. They test matching, missing and
ambiguous evidence, failed checks, retries, stale assignment/checkout identity,
and the six-role lifecycle sequence with QA retries. These are not live Codex
executions. Before installation, conduct a reviewed disposable Windows acceptance
run with a genuine failing test, correction, passing retry, blocked approval,
and real native transcript verification. If schema compatibility is missing,
report incomplete rather than weaken the gate.

Main, installed runtime, hooks, approvals and owner state stay unchanged until
reviewed consolidation and authorized acceptance.

## Directory-task QA report versus check outcome (private 1.3.8)

A specialist may finish collecting and reporting a test result while the tested command genuinely fails. That completed assignment report remains useful evidence; it is not a passing QA gate. A current corroborated nonzero exit can offer a bounded corrective editor even if the report outcome was completed. Both kinds of verified failed-check history count towards the same two corrective rounds. After an edit that supersedes a failed check, delegate a fresh independent check for the updated work rather than retrying the historical result.

A blocked, missing, unsupported or contradictory check result does not establish an actual product failure. The scoped broker emits a concise owner-review reason and current verification status; it does not launch another agent or replay the command. Pending/uncertain dispatch, cancellation, lifecycle requests, unexpected checkout changes, dedicated reviewed workflow gates and previous evidence protections retain their existing authority boundaries. These changes are private and are not in public 1.3.6.

For reviewed workflows (private 1.3.11), an exact native-correlated nonzero check is a verified failed step even when its report was successfully collected. No proof or checkout guards change. A correction outside the approved graph requires a fresh owner review; ambiguous dispatch and missing proof never authorize repeated work. Public 1.3.6 does not contain this change.
