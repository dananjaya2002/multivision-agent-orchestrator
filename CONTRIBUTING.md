# Contributing

Use a scoped review branch and a pull request. Explain the problem, intended behavior, and what you actually verified. Use synthetic projects and isolated configuration in tests. Never include real task payloads, session transcripts, credentials, or a workstation configuration.

Use the repository's pinned tooling. Run focused regression tests first, then lint, architecture checks, and the full test suite. Note platform skips and distinguish mock results from live Windows acceptance. Changes to install/uninstall, approvals, or worker recovery need specific review.

For documentation changes, run these checks from the checkout with Node.js 24 and npm available.

```powershell
node --test tests/release-package.test.cjs tests/packed-cli-smoke.test.cjs
```

The first check validates the npm inventory and packaged documentation links. The second installs a local archive into a temporary prefix. Keep README assets in the approved inventory and use a public-safe Git author address.
