'use strict';

// Shared by the package regression and the standalone builder, which verifies
// the files extracted from the real npm archive before embedding them.
const fs = require('node:fs');
const path = require('node:path');

const forbiddenPath = /(?:^|\/)(?:organization(?:\.local)?\.json|node_modules|\.git|\.env[^/]*|\.npmrc|capability\.key|state\.json|vault-note\.cjs|herdr-vault-note\.rules|test-output|clients|reports|[^/]+\.(?:pem|pfx))(?:\/|$)/i;
const workstationText = /(?:\b[A-Z]:[\\/]+(?:Users|Tools)[\\/]+[A-Z0-9._-]+|(?:^|[ \t"'(])\/(?:home|Users)\/[A-Z0-9._-]+)(?=[\\/\s"'.,;:)]|$)/im;
const personalEmailText = /\b[A-Z0-9._%+-]+@(?![A-Z0-9.-]+\.(?:example|invalid|test)\b|example\.(?:com|org|net)\b|users\.noreply\.github\.com\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const credentialText = /(?:-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{35,}|npm_[A-Za-z0-9]{34,}|AKIA[0-9A-Z]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})/;
const textExtension = /\.(?:md|json|cjs|js|ps1|cmd|html|css|svg|toml|rules)$/i;
const markdownLink = /\[[^\]\r\n]+\]\(([^)\s]+)/g;

function assertPackagePaths(paths) {
  const seen = new Set();
  for (const name of paths) {
    if (typeof name !== 'string' || !name || /[\\:\r\n]/.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..') ||
        forbiddenPath.test(name) || seen.has(name.toLowerCase())) {
      throw new Error('An unexpected or private path was found in the package file list.');
    }
    seen.add(name.toLowerCase());
  }
}

function assertPackageContents(root, paths) {
  assertPackagePaths(paths);
  const included = new Set(paths);
  for (const name of paths) {
    if (!textExtension.test(name)) continue;
    const content = fs.readFileSync(path.join(root, name), 'utf8');
    if (workstationText.test(content) || personalEmailText.test(content) || credentialText.test(content)) {
      throw new Error('Review private text in packaged file: ' + name);
    }
    if (!/\.md$/i.test(name)) continue;
    for (const [, raw] of content.matchAll(markdownLink)) {
      const target = raw.split('#', 1)[0];
      if (!target || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const dest = path.posix.normalize(path.posix.join(path.posix.dirname(name), target)).replace(/\/$/, '');
      if (!included.has(dest) && !paths.some(file => file.startsWith(dest + '/'))) {
        throw new Error('Packaged documentation link cannot resolve: ' + name + ' -> ' + target);
      }
    }
  }
}

function assertRecoveryIncluded(paths) {
  for (const name of ['src/team-recovery.cjs', 'src/reconcile-exited-worker.cjs', 'src/tasks/workflow-cleanup.cjs']) {
    if (!paths.includes(name)) throw new Error('Missing recovery file in release package: ' + name);
  }
}
module.exports = { assertPackagePaths, assertPackageContents, assertRecoveryIncluded };
