module.exports = {
  forbidden: [
    { name: 'no-new-cycles', severity: 'error', from: {}, to: { circular: true } }
  ],
  options: { doNotFollow: { path: 'node_modules' } }
};
