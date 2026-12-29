#!/usr/bin/env node
'use strict';
const {
    assertRestoreJournalReady,
} = require('../startup/assertRestoreJournal');
function values(argv) {
    const out = {};
    for (let index = 0; index < argv.length; index += 2) {
        const key = argv[index],
            value = argv[index + 1];
        if (!key?.startsWith('--') || value === undefined)
            throw new Error('RESTORE_JOURNAL_ARGS');
        out[key.slice(2)] = value;
    }
    return out;
}
function main() {
    const input = values(process.argv.slice(2)),
        mode = input.mode || 'normal',
        restoreId = input['restore-id'] || null;
    assertRestoreJournalReady({
        operationsRoot: input['operations-root'] || null,
        dbPath: input.db,
        mode,
        restoreId,
        nodeEnv: process.env.NODE_ENV,
    });
}
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
module.exports = { main };
