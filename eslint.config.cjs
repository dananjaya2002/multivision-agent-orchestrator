module.exports = [{
  files: ['**/*.cjs', '**/*.js'],
  ignores: ['node_modules/**', '.scratch/**', 'test-output/**', 'coverage/**'],
  rules: {
    'no-dupe-args': 'error',
    'no-unreachable': 'error',
    'no-constant-condition': ['error', { checkLoops: false }]
  }
}];
