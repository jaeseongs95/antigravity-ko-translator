#!/usr/bin/env node
'use strict';

/**
 * Thin CLI wrapper delegating plugin lifecycle commands (`--status`, `--install`, `--uninstall`, `--rollback`, `--help`)
 * to `host/cli.js`. Enforces the Node.js `>= 24.0.0` guard before loading any third-party dependency or reading disk state.
 */
const { assertCliMainNodeVersion } = require('../host/node-version-guard');

if (require.main === module) {
  assertCliMainNodeVersion('[ko-thought-translator]');
  /** @type {{ buildStatusReport: typeof import('../host/cli').buildStatusReport, runCli: typeof import('../host/cli').runCli }} */
  const cli = require('../host/cli');
  cli.runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`[ko-thought-translator] error: ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
} else {
  /** @type {{ buildStatusReport: typeof import('../host/cli').buildStatusReport, runCli: typeof import('../host/cli').runCli }} */
  module.exports = require('../host/cli');
}
