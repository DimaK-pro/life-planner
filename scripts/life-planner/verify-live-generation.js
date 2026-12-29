#!/usr/bin/env node
'use strict';
const path = require('node:path'),
    {
        verifyLiveGeneration,
    } = require('../../backend/startup/verifyRuntimeGeneration');
function value(flag) {
    const index = process.argv.indexOf(flag);
    if (index < 0 || !process.argv[index + 1])
        throw new Error(`missing ${flag}`);
    return process.argv[index + 1];
}
function main() {
    const result = verifyLiveGeneration({
        operationsRoot: path.resolve(value('--operations-root')),
        child: value('--child'),
        expectedImageId: value('--expected-image-id'),
    });
    process.stdout.write(
        JSON.stringify({
            schema: 'life-planner-generation-verification-v1',
            generation_id: result.generation_id,
            app_commit: result.app_commit,
            image_id: result.image_id,
            tree_digest: result.tree_digest,
        }) + '\n'
    );
}
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
