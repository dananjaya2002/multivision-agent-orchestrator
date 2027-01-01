<div align="center">
  <img src="dashboard/favicon.svg" width="64" alt="MultiVision icon">
  <h1>MultiVision</h1>
  <p>Coordinate local coding-agent teams and follow their work in one dashboard.</p>
  <a href="https://multivision.sdkonline.dev/">Website</a> · <a href="#install">Install</a> · <a href="#quick-start">Quick start</a> · <a href="https://multivision.sdkonline.dev/docs">Documentation</a> · <a href="https://www.npmjs.com/package/multivision-agent-orchestrator">npm</a> · <a href="CONTRIBUTING.md">Contributing</a>
</div>

<p align="center">
  <a href="https://www.npmjs.com/package/multivision-agent-orchestrator"><img alt="npm version" src="https://img.shields.io/npm/v/multivision-agent-orchestrator"></a>
  <a href="https://github.com/dananjaya2002/multivision-agent-orchestrator/actions/workflows/source-import-smoke.yml"><img alt="Windows and Ubuntu CI" src="https://github.com/dananjaya2002/multivision-agent-orchestrator/actions/workflows/source-import-smoke.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/dananjaya2002/multivision-agent-orchestrator/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/dananjaya2002/multivision-agent-orchestrator"></a>
</p>

[![Watch the two-minute MultiVision demo — real compatibility checks, agent coordination and verified results](https://multivision.sdkonline.dev/media/demo-thumbnail.png)](https://multivision.sdkonline.dev/#demo)

[Watch the two-minute, captioned product demo →](https://multivision.sdkonline.dev/#demo)

MultiVision is a Windows-first owner dashboard and CLI for local coding-agent work. A Codex coordinator delegates to specialists, tracks their progress and collects reports through [Herdr](https://github.com/herdrdev/herdr), the independently developed agent runtime.

- **Coordinate a team.** Use Codex as the general coordinator and add eligible Codex or OpenCode specialists.
- **Choose your coordinator.** In a saved directory team, select a supported Codex member by its stable ID to coordinate using its model and guidance for that team only. The member receives delegate-only authority for that task; other members keep their own capabilities. The scoped OpenCode coordinator remains limited to its separately reviewed read-only lane.
- **Follow the work.** Review tasks, reports, agents and workspace state from the local dashboard.
- **Keep control.** Review project access and lifecycle actions. Native sandbox and approval rules remain in force.
- **Check compatibility.** Run reviewed synthetic Read, Edit, fixed QA and Delegate tests in a disposable team. An OpenCode Delegate pass covers that strict test only and does not establish general coordinator support.

## Install

Use Node.js 22 or later (the latest Node.js 24 LTS recommended), npm and a separately installed Codex CLI. Finish active work before replacing an installation. Run setup in an owner terminal outside Herdr.

~~~powershell
npm install -g multivision-agent-orchestrator
multivision --version
multivision init
~~~

The version command prints the installed package version. See the [releases](https://github.com/dananjaya2002/multivision-agent-orchestrator/releases) for the latest published version. The setup wizard checks the Node.js version before configuring tools. It can recommend a newer LTS release; declining an optional update continues setup. Below Node.js 22, setup and dashboard use require upgrading. If you accept the update, follow the official download or your existing version manager, open a fresh terminal, confirm `node --version` and rerun `multivision init`. MultiVision never replaces Node.js or changes its PATH without your action. Finish active tasks before updating Node.js; older saved project directory bindings may require a new owner review if their runtime identity changes. The setup wizard can offer to install Herdr if it is missing. Review the optional Codex MCP and session hook changes, then review the hooks in Codex. Installing the npm package alone does not configure Codex. A registered project is not required for setup.

If PowerShell blocks npm's script shims under your existing execution policy, use <code>npm.cmd</code> and <code>multivision.cmd</code> for these commands.

## Quick start

~~~powershell
multivision doctor --text
multivision preflight --text
multivision
~~~

Doctor and preflight provide read-only readiness checks. Preflight checks the roster without starting agents. Resolve reported blockers before assigning work. On a fresh installation, the last command runs the guided setup first and opens the owner dashboard only after it completes. Existing installations open directly. Keep its local URL private.

On Windows, use `multivision start` to run the dashboard in the background, `multivision status` to inspect it, and `multivision stop` to stop the verified instance. For read-only terminal checks, use `multivision connections --status` and `multivision role-tests --status`; these do not start models.

In **Settings → Connections**, check the tools you intend to use. Open a fresh connected Codex chat in a disposable folder and try:

> Use MultiVision to have a specialist read the README and report the first setup step. Leave all files unchanged.

Review the requested directory before approving it. Follow the assignment in **Tasks** and compare its report with the file. For a named project, use <code>multivision project init demo "C:\Work\Demo"</code> with your own key and path.

## Reset local app settings

**Settings → Diagnostics & maintenance → Reset MultiVision** lets you select which reviewed local MultiVision data to back up. Linked application settings and task data stay together; connection cache, the compatibility test workspace, and diagnostic/cleanup history can be selected separately. Unchecked categories are preserved. Finish or cancel active tasks and close other MultiVision sessions and MCP processes. The confirmation can include the verified idle default Herdr session, including a retained session from an earlier launch, with explicit consent; saved layout and data stay intact, but live idle shells end and unsaved terminal history may be lost. Stop other or unverified Herdr sessions separately before applying. The dashboard closes after a successful reset; run `multivision` to reopen it (and register projects again only if application settings were reset). Projects, worktrees, installed tools, native credentials and independent integrations are retained. To disconnect the MultiVision-owned Codex connection, review that separate action in Connections before resetting.

## Finish or remove

Review idle targets in **Workspaces &amp; sessions** before closing them. On Ctrl+C, the launcher defaults to keeping Herdr running. Choosing <code>N</code> requests a stop only for the server that launch started, subject to idle and empty-workspace checks.

Finish active work and close dashboards, parent sessions and agents before removal:

~~~powershell
multivision remove
~~~

The removal wizard offers separate choices for owned Codex entries and an eligible MultiVision-installed Herdr package. Both default to keeping them. Keeping Codex references to this installation cancels removal. For a verified idle Herdr server, removal offers to stop it and remove the owned package after showing the consequences for open idle terminals. Active or ambiguous servers and independently managed OpenCode integrations remain protected. Projects, worktrees and history are kept by default. After successful removal, the wizard asks whether to keep MultiVision application data [Y/n]. Enter or Y keeps it. N reviews the application settings, history, caches and diagnostics; type yes to confirm permanent cleanup for a fresh installation. Project folders, worktrees and unrelated data remain protected. Direct npm uninstall bypasses integration cleanup.

Ordinary npm updates skip MultiVision's active-work check. For a verified local archive, use <code>multivision update &lt;local-package.tgz&gt; --sha256 &lt;release-checksum&gt;</code>. The npm package omits legacy Windows wrappers and scheduled cleanup.

## Documentation

- [Setup and troubleshooting](https://multivision.sdkonline.dev/docs)
- [Architecture and recovery](docs/architecture.md)
- [Agent guide](docs/AGENT-GUIDE.md) and [evidence verification](docs/EVIDENCE-VERIFICATION.md)
- [Changelog](CHANGELOG.md) and [release checklist](docs/release-checklist.md)

Developed privately; public source starts at 1.0.9. Earlier milestones are in the changelog.

## Development

From a source checkout with Node.js 24 and npm:

~~~powershell
npm ci
npm test
~~~

The source manifest intentionally retains <code>private: true</code>. The full suite includes platform-specific tests and uses pinned development dependencies. See [Contributing](CONTRIBUTING.md) for focused checks and review guidance.

## Security and license

Report security issues privately as described in [SECURITY.md](SECURITY.md). MultiVision's original code is licensed under [Apache-2.0](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for independently licensed components.

MultiVision builds on [Herdr](https://github.com/herdrdev/herdr) for agent sessions. Thank you to its maintainers.
