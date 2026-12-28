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

![MultiVision team dashboard](https://multivision.sdkonline.dev/media/team.webp)

MultiVision is a Windows-first owner dashboard and CLI for local coding-agent work. A Codex coordinator delegates to specialists, tracks their progress and collects reports through [Herdr](https://github.com/herdrdev/herdr), the independently developed agent runtime.

- **Coordinate a team.** Use Codex as the general coordinator and add eligible Codex or OpenCode specialists.
- **Follow the work.** Review tasks, reports, agents and workspace state from the local dashboard.
- **Keep control.** Review project access and lifecycle actions. Native sandbox and approval rules remain in force.
- **Check compatibility.** Run reviewed synthetic Read, Edit, fixed QA and Delegate tests in a disposable team. An OpenCode Delegate pass covers that strict test only and does not establish general coordinator support.

## Install

Use Node.js 20 or later (24 recommended), npm and a separately installed Codex CLI. Finish active work before replacing an installation. Run setup in an owner terminal outside Herdr.

~~~powershell
npm install -g multivision-agent-orchestrator@1.0.9
multivision --version
multivision init
~~~

For the published 1.0.9 package, the version command prints <code>MultiVision 1.0.9</code>. This source branch also contains an unreleased 1.0.10 candidate. The setup wizard can offer to install Herdr if it is missing. Review the optional Codex MCP and session hook changes, then review the hooks in Codex. Installing the npm package alone does not configure Codex. A registered project is not required for setup.

If PowerShell blocks npm's script shims under your existing execution policy, use <code>npm.cmd</code> and <code>multivision.cmd</code> for these commands.

## Quick start

~~~powershell
multivision doctor --text
multivision preflight --text
multivision
~~~

Doctor and preflight provide read-only readiness checks. Preflight checks the roster without starting agents. Resolve reported blockers before assigning work. On a fresh installation, the last command runs the guided setup first and opens the owner dashboard only after it completes. Existing installations open directly. Keep its local URL private.

In **Settings → Connections**, check the tools you intend to use. Open a fresh connected Codex chat in a disposable folder and try:

> Use MultiVision to have a specialist read the README and report the first setup step. Leave all files unchanged.

Review the requested directory before approving it. Follow the assignment in **Tasks** and compare its report with the file. For a named project, use <code>multivision project init demo "C:\Work\Demo"</code> with your own key and path.

## Finish or remove

Review idle targets in **Workspaces &amp; sessions** before closing them. On Ctrl+C, the launcher defaults to keeping Herdr running. Choosing <code>N</code> requests a stop only for the server that launch started, subject to idle and empty-workspace checks.

Finish active work and close dashboards, parent sessions and agents before removal:

~~~powershell
multivision remove
~~~

In the unreleased 1.0.10 candidate, the wizard offers separate choices for owned Codex entries and an eligible MultiVision-installed Herdr package. Both default to keeping them. Keeping Codex references to this installation cancels removal. For a verified idle Herdr server, removal offers to stop it and remove the owned package after showing the consequences for open idle terminals. Active or ambiguous servers and independently managed OpenCode integrations remain protected. Projects and history remain in place. Direct npm uninstall bypasses integration cleanup.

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
