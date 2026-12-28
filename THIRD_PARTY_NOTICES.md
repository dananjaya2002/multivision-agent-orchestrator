# Third-party components

[Apache-2.0](LICENSE) applies to MultiVision's original code. It does not relicense separately licensed software or establish redistribution rights for other material.

| Component | How it is used | License information |
| --- | --- | --- |
| Herdr | External agent runtime; not bundled in the npm package or standalone setup payload. | [Herdr v0.9.5 license](https://github.com/herdrdev/herdr/blob/v0.9.5/LICENSE) |
| Node.js | External for the npm package. The standalone Windows setup bundles Node.js and its accompanying license file. | [Node.js v24.24.0 license](https://github.com/nodejs/node/blob/v24.24.0/LICENSE); see the bundled runtime's license for the exact packaged version. |
| Codex and OpenCode | Independently installed tools; not bundled. | Refer to each tool's distribution terms. |

This inventory is not a release clearance. Before distributing a package, review the exact archive for any additional third-party code, Windows helpers, or artwork, confirm which material is authorized for redistribution, and preserve any required notices. See the [release checklist](docs/release-checklist.md).
