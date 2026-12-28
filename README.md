# MultiVision

<img src="dashboard/favicon.svg" width="48" height="48" alt="MultiVision dashboard icon">

Give a coding task to Codex, follow the specialists working on it, and review their reports in one local dashboard. MultiVision uses Herdr to manage agent sessions and checks workspace ownership before it lets you close them.

**Windows-first · [npm 1.0.9](https://www.npmjs.com/package/multivision-agent-orchestrator/v/1.0.9) · [Changelog](CHANGELOG.md)**

[Read the setup guide](https://multivision.sdkonline.dev/)

![MultiVision team dashboard](https://multivision.sdkonline.dev/media/team.webp)

## Start in PowerShell

Use Node.js 20 or later (24 recommended) and a separately installed Codex CLI. Finish active work before replacing an installation. Use an owner terminal outside Herdr.

```powershell
npm.cmd install -g multivision-agent-orchestrator@1.0.9
multivision.cmd --version
multivision.cmd init
```

Expect `MultiVision 1.0.9`. The wizard can offer to install Herdr if missing. Review the optional Codex MCP and session hook changes, then review the hooks in Codex. Installing the npm package alone leaves Codex unchanged. You can finish setup without registering a project.

```powershell
multivision.cmd doctor --text
multivision.cmd preflight --text
multivision.cmd
```

The first two commands share read-only readiness checks. Preflight checks the roster without starting agents. Resolve any blockers before assigning work. The last command opens the owner dashboard. Keep the local dashboard URL private.

## Try a small task

1. In **Settings → Connections**, check the tools you intend to use. Use Codex as the general coordinator. You can add OpenCode specialists if you have OpenCode installed.
2. Open a fresh connected Codex chat in a disposable folder with a README. Try “Use MultiVision to have a specialist read the README and report the first setup step. Leave all files unchanged.”
3. Check the requested directory before approving it. Follow the assignment in **Tasks**, then compare the returned report with the file. Native sandbox and approval rules still apply.

For a named project, run `multivision.cmd project init demo "C:\Work\Demo"` with your own project key and path. **Settings → Get started** also supports registering an empty folder under your home directory.

### What does a compatibility pass mean?

**Connections → Role Compatibility** runs Read, Edit, a fixed QA check and Delegate in a disposable team. Inspect each stage separately. An OpenCode Delegate pass covers only that strict synthetic test. General coordination still requires Codex. A QA pass grants no additional shell permissions, and testing leaves live teams unchanged.

## Finish a session

In **Teams & folders**, refresh workspaces and review idle targets before closing them. Leave active or uncertain sessions alone. Archiving settled tasks keeps their reports.

Press Ctrl+C in the bare launcher. Enter keeps Herdr running. Choosing N requests a stop only for the server this launch started, subject to idle and empty-workspace checks. The dashboard can retire overdue idle specialists while running. The npm package omits legacy Windows wrappers and scheduled cleanup.

## Update or remove

Finish active work before updating. Ordinary npm updates skip MultiVision’s active-work check. For a verified local archive, use `multivision.cmd update <local-package.tgz> --sha256 <release-checksum>`.

Close dashboards, parent sessions and agents, then run `multivision.cmd remove` in an interactive Windows terminal. The wizard offers separate choices for owned Codex entries and eligible Herdr installations. Both default to keeping them. Keeping Codex references to this installation cancels removal. Only a verified MultiVision-installed Herdr package with no running Herdr processes is eligible. Independent installations, projects and history stay in place.

Direct npm uninstall bypasses integration cleanup. To review the connection separately, use `multivision.cmd setup connect` or **Settings → Connections**. To remove owned Codex entries separately, run `multivision.cmd setup disconnect --apply`.

## Learn more

- [Architecture and recovery](docs/architecture.md) · [Agent guide](docs/AGENT-GUIDE.md) · [Evidence verification](docs/EVIDENCE-VERIFICATION.md)
- [Contributing](CONTRIBUTING.md) · [Report a security issue privately](SECURITY.md) · [Release checklist](docs/release-checklist.md)
- [Apache-2.0 for original MultiVision code](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
