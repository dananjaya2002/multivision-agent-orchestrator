# Recover an interrupted managed OpenCode rehearsal

Managed OpenCode diagnostics use a separate Codex sign-in and an owner-only
lease under the MultiVision application data directory. A failed shutdown
check intentionally leaves the lease in place. Starting another test does
not take it over. Do not clear the lease just because a test timed out.

1. Stop initiating compatibility checks. Identify the exact generated
   `mv-opencode-worker-<id>` scratch root, its `state/state.json`, the test
   task ID, and the exact `mv-oc-work-<id>` Herdr session that was recorded
   while running it. If the endpoint cannot be positively tied to that
   scratch run, leave the lease alone. Do not infer ownership from an
   approximate time or merely from a similar session name.
2. In the scratch state only, inspect the exact task and its owner session.
   Require one matching task with a terminal state and no registered runner
   PID or startup sentinel. Also check the Windows process list for that
   exact session's detached runner, the managed OpenCode diagnostic child
   that used this profile, and any other managed Codex profile test child.
   If identity is uncertain or a matching process is active, stop the
   recovery. Do not kill processes or stop the normal Herdr server.
3. With Herdr's reviewed installed executable, run the read-only command
   `herdr --session <exact-test-session> status server`. Require both
   `status: not running` and the specifically named
   `sessions/<exact-test-session>/herdr.sock` endpoint in its output. A
   missing executable, timeout, generic server status or different socket
   is not proof. Recheck these conditions immediately before quarantine.
4. Confirm `managed-codex-compatibility/active-run.lock` is the same regular
   file left by this attempt (owner-only directory, no reparse points,
   stable file hash and creation/modification time matching the reviewed
   run). If it changed or another run may own it, stop. On the owner's
   explicit instruction, quarantine only that one file by renaming it to a
   unique filename in the same directory; do not overwrite any file. Do
   not read or paste the lease's contents. Do not move the test profile,
   isolated sign-in, worker reports or organization settings.
5. Verify the original lease path is gone, the quarantined file has the
   same hash, and the reviewed profile is still recognized. The diagnostic
   remains failed unless its own native proof was verified. Recovery does
   not change a task outcome or authorize a new run. Scratch credential
   files are private; do not open or forward their contents.
