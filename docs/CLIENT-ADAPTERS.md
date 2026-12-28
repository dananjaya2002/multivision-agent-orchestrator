# Alternative local MCP clients (Phase 6)

Phase 6 introduces opt-in local stdio profiles while retaining the existing
Codex SessionStart token contract and stable MCP entrypoint. This is not a
network or remote authentication service. The same OS user and local installation
remain the trust boundary; it is not isolation against arbitrary same-user code.

## Owner enrollment (after reviewed installation)

From an interactive owner terminal outside Herdr:

    node src/cli.cjs client-enroll demo read
    node src/cli.cjs client-list
    node src/cli.cjs client-revoke SESSION_ID

Replace demo with an allowlisted project key. Enrollment requires typing the
exact confirmation and returns a credential-file path, not its contents.
Profiles last seven days, are limited to one project, and have read, submit,
or edit access. Submit permits scoped work without source/test-file edits;
edit permits explicitly authorized scoped edits. All normal worker approval,
checkout and QA gates remain active. The client must request explicit owner
authorization for every task; the profile is a standing upper permission bound,
not cryptographic proof of each human instruction.

Configure a compatible local MCP client to launch node with the installed
absolute src/mcp-server.cjs path and set its server environment variable
HSO_CLIENT_CREDENTIAL_FILE to the returned absolute credential-file path.
Do not paste the token into a prompt, shell arguments, logs or Git. Use a
separate client profile per trusted client. Read-only profiles advertise only
read tools. Bound clients omit session_id and session_token. Task submission
requires task_scope and allow_file_edits. Project-wide history reads include
older authorized local-owner tasks; cancellation is restricted to the client's
own tasks. Cross-conversation resume is reserved for the existing Codex owner
workflow; clients can submit a new explicit scoped task. Same-team continuation
is supported with the original authorization.

Closing the stdio process does not cancel accepted work. Revocation or expiry
denies subsequent calls and preserves accepted tasks until settlement; cleanup
then uses existing graceful retirement. Revocation does not delete reports.
Expired credentials require new enrollment. The existing local sweeper must
remain operational. Revoke before removing a client configuration.

## Security and acceptance

Credential files use exclusive creation and private POSIX modes; Windows relies
on the owner-only ACL of the local application data directory. Verify Windows
ACLs before enrollment; no ACL modification is performed by this change.
The registry stores a digest rather than the raw token. No network transport,
third-party OAuth, remote ChatGPT access, or arbitrary client executables are
implemented. Local clients must be trusted to protect their credential files.
The Codex hook cannot issue credentials for reserved client IDs.

Run npm test on Windows and Ubuntu. Offline fixtures validate enrollment,
credential separation, project isolation, read/submit/edit limits, explicit
scopes, history retrieval, cancellation, expiry and revocation. Actual client
configuration, Windows ACLs, agent approvals and detached execution still
require authorized live Windows acceptance before deployment. Roll back to
the reviewed source release without discarding private task reports or state.
