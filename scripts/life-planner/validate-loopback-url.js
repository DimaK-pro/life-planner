#!/usr/bin/env node
'use strict';
function validateLoopbackHttp(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error('LOOPBACK_URL_REQUIRED');
    }
    if (
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost'].includes(url.hostname) ||
        url.username ||
        url.password ||
        !/^[0-9]+$/.test(url.port) ||
        Number(url.port) < 1 ||
        Number(url.port) > 65535 ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
    )
        throw new Error('LOOPBACK_URL_REQUIRED');
    return url.toString();
}
if (require.main === module) {
    try {
        process.stdout.write(validateLoopbackHttp(process.argv[2]) + '\n');
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
module.exports = { validateLoopbackHttp };
