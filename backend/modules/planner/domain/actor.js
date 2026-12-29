'use strict';

const { types } = require('node:util');
const { PlannerError } = require('./errors');

const ACTOR_KEYS = Object.freeze([
    'kind',
    'userId',
    'ownerUid',
    'ownerTimeZone',
    'apiTokenId',
]);

function invalidActor() {
    throw new PlannerError(401, 'INVALID_ACTOR');
}

function isIanaTimeZone(value) {
    if (typeof value !== 'string' || value.length === 0) return false;

    try {
        new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
        return value === 'UTC' || value.includes('/');
    } catch (_error) {
        return false;
    }
}

function actorSnapshot(actor) {
    if (
        actor === null ||
        typeof actor !== 'object' ||
        types.isProxy(actor) ||
        Array.isArray(actor)
    ) {
        invalidActor();
    }

    const prototype = Object.getPrototypeOf(actor);
    if (prototype !== Object.prototype && prototype !== null) invalidActor();

    const ownKeys = Reflect.ownKeys(actor);
    if (
        ownKeys.length !== ACTOR_KEYS.length ||
        ownKeys.some((key) => typeof key !== 'string') ||
        ACTOR_KEYS.some((key) => !ownKeys.includes(key))
    ) {
        invalidActor();
    }

    const snapshot = {};
    for (const key of ACTOR_KEYS) {
        const descriptor = Object.getOwnPropertyDescriptor(actor, key);
        if (
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            invalidActor();
        }
        snapshot[key] = descriptor.value;
    }

    return snapshot;
}

function assertServiceActor(actor) {
    const snapshot = actorSnapshot(actor);
    if (
        !['ui', 'hermes'].includes(snapshot.kind) ||
        !Number.isSafeInteger(snapshot.userId) ||
        snapshot.userId < 1 ||
        typeof snapshot.ownerUid !== 'string' ||
        snapshot.ownerUid.length < 1 ||
        snapshot.ownerUid.length > 255 ||
        !isIanaTimeZone(snapshot.ownerTimeZone) ||
        (snapshot.kind === 'ui'
            ? snapshot.apiTokenId !== null
            : !Number.isSafeInteger(snapshot.apiTokenId) ||
              snapshot.apiTokenId < 1)
    ) {
        invalidActor();
    }

    return Object.freeze(snapshot);
}

module.exports = { ACTOR_KEYS, assertServiceActor };
