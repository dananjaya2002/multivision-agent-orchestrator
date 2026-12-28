# Standalone Windows CLI (private preview)

The x64 setup executable installs `multivision.exe` and a private Node.js 24
runtime under `%LOCALAPPDATA%\Programs\MultiVision CLI`, and adds that folder
to the current user's PATH. It does not change machine PATH, install npm,
adjust script policy, edit shell profiles, or enable Herdr/Codex integrations.

From a terminal in the directory containing the verified setup executable:

```powershell
.\MultiVision-Setup.exe install
```

On an interactive install the setup wizard runs automatically. Use
`install --no-wizard` to install the CLI alone. Run `multivision setup wizard`
later to review installed Herdr integrations and explicitly choose any changes.

If Herdr TUI is missing on Windows x64, **Install Herdr TUI** shows the stable
version and asks for confirmation. The wizard downloads the official archive,
checks its published SHA-256, checks the executable version, and adds the
separate **MultiVision Herdr** folder to your user PATH. It never replaces an
existing Herdr or changes PowerShell policy. This is an archive install, not
Herdr’s managed installer; Uninstall keeps Herdr unless you opt in to removing it.
The official manual-install guide is still available from the menu.

The wizard can finish while Herdr is stopped. Run `multivision` to start Herdr and print the private dashboard link, then rerun the wizard to choose supported CLIs.
The wizard does not assign agents or models.
It does not install third-party executables, choose a project, modify agent
assignments or start agents. Missing CLIs are installed separately from their
official distribution; rerun the wizard once they are available.

`multivision setup opencode` prepares a standalone OpenCode 1.x demo profile in
MultiVision's local data directory. It can reuse an existing loopback model or
offer the reviewed Qwen3 demo download via an already running local Ollama
installation. This does not enable managed OpenCode V2 or assign any model to
an agent. Use the dashboard for agent assignments.

Open a fresh Command Prompt or PowerShell window. If an already-running terminal
application still inherits its old environment, close the application and
reopen it from Start.

```text
multivision --version
```

The standalone launcher and npm CLI both print only the package version.
Use `multivision doctor` for the setup ID and source revision when available.
The setup ID matches the ten-character suffix on the installer filename.

On a fresh install, run `multivision doctor` or `multivision preflight` from
any folder to check CLI availability. Run `multivision dashboard` without registering a project. Use `multivision project init <project-key>` if
you want to choose the project key first. Neither diagnostics command initializes
a project. Herdr and your chosen agent CLI are separate prerequisites for live work.

Use one installer filename for all three operations:

```powershell
.\MultiVision-Setup.exe install
.\MultiVision-Setup.exe update
.\MultiVision-Setup.exe uninstall
```

New builds record the installed file hashes, so the same filename can be used
after swapping installer builds. An older installation without that receipt
still needs its original setup executable once. The installed command remains
`multivision`; `multivision --version` identifies the build.

Uninstall keeps Herdr by default. In an interactive terminal, it asks whether
to remove a Herdr package that the wizard installed and recorded. To choose
explicitly, use `uninstall --keep-herdr` or `uninstall --remove-herdr`.
It will not remove a running Herdr, a pre-existing/manual installation, or a
package whose files changed. It does not remove Herdr settings, saved sessions,
MultiVision project data or integrations. A Herdr install made by an older
wizard may not have an ownership receipt and will be left alone.

To remove only MultiVision's Codex MCP registration and session hooks, run
`multivision setup disconnect` to preview, then `multivision setup disconnect --apply`
from an interactive owner terminal. It leaves broker rules, the Windows cleanup
task, and unrelated Codex settings alone. It refuses unverified entries and
active MultiVision work. The setup executable alone does not remove integrations.
For full legacy integration cleanup, see [integration cleanup steps](../../docs/WINDOWS-QUICKSTART.md#repair-and-rollback).

Close MultiVision processes before uninstalling. The uninstaller verifies
installed files before removing them and stops if a file is unknown or changed.
Do not install alongside an npm launcher exposed on PATH. Close MultiVision before an update. Run the new verified setup executable with `update` to replace only the CLI. Setup validates the existing receipt, stages the new files, and preserves PATH, Herdr, projects, and integrations. It does not download releases.

## Build offline

On x64 Windows with the .NET Framework C# compiler, Windows tar, and a local
Node.js 24 installation with npm, extract an official Node.js 24 x64 ZIP after
verifying its published SHA-256. Pass the extracted directory (containing
`node.exe` and `LICENSE`) and the executable's SHA-256 to:

```powershell
node windows/native-cli/build.cjs "<verified Node.js directory>" "<node.exe SHA-256>"
```

Build from a clean checkout at the reviewed Git revision. The installer embeds
`app/release-build.json` with the package version, Git revision, npm archive
integrity and Node executable SHA-256. Dashboard Doctor displays the version
and source revision. Record the builder's full installer SHA-256 alongside this
metadata for unsigned builds. If signing, record the hash of the final signed file.

The builder packages the same allowlisted application files as npm, bundles
the supplied runtime and its license, and creates an unsigned private setup
executable in `dist` without publishing or running the installer.
