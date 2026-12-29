'use strict';

const { createHash } = require('node:crypto');
const { types } = require('node:util');
const { sha256Jcs } = require('./canonical-json');

function invalidInput() {
    throw new TypeError('INVALID_TASK_ETAG_INPUT');
}

function readProjectionValue(projection, key) {
    const descriptor = Object.getOwnPropertyDescriptor(projection, key);
    if (
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
    ) {
        invalidInput();
    }
    return descriptor.value;
}

function computeTaskEtag(projection) {
    if (
        projection === null ||
        typeof projection !== 'object' ||
        types.isProxy(projection) ||
        Array.isArray(projection)
    ) {
        invalidInput();
    }

    const prototype = Object.getPrototypeOf(projection);
    if (prototype !== Object.prototype && prototype !== null) invalidInput();

    const uid = readProjectionValue(projection, 'uid');
    const plannerRevision = readProjectionValue(projection, 'planner_revision');
    if (
        typeof uid !== 'string' ||
        uid.length < 1 ||
        uid.length > 255 ||
        !Number.isSafeInteger(plannerRevision) ||
        plannerRevision < 1
    ) {
        invalidInput();
    }

    let uidHash;
    try {
        uidHash = sha256Jcs(uid);
    } catch (_error) {
        invalidInput();
    }
    return `"task:${uidHash}:${plannerRevision}"`;
}

function sha256Utf8(value) {
    return createHash('sha256')
        .update(Buffer.from(value, 'utf8'))
        .digest('hex');
}

function computeAgreementEtag(note) {
    return sha256Jcs({
        uid: note.uid,
        owner_id: note.user_id,
        updated_at: new Date(note.updated_at).toISOString(),
        content_sha256: sha256Utf8(note.content || ''),
    });
}

module.exports = { computeTaskEtag, computeAgreementEtag };
