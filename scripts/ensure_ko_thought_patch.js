#!/usr/bin/env node
'use strict';

/**
 * Thin CLI wrapper delegating plugin lifecycle commands (`--status`, `--install`, `--uninstall`, `--rollback`) to `host/cli.js`.
 *
 * @type {{ buildStatusReport: typeof import('../host/cli').buildStatusReport, runCli: typeof import('../host/cli').runCli }}
 */
const cli = require('../host/cli');

if (require.main === module) {
  cli.runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`[ko-thought-translator] error: ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}

module.exports = cli;
