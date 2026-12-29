'use strict';

const { createHash } = require('node:crypto');
const { types } = require('node:util');

function fail(code) {
    throw new Error(code);
}

function assertUnicode(value) {
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);

        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                fail('INVALID_UNICODE');
            }
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            fail('INVALID_UNICODE');
        }
    }
}

function dataDescriptor(value, key) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
        !descriptor ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
    ) {
        fail('NON_JSON_VALUE');
    }
    return descriptor;
}

function emitArray(value, ancestors) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
        fail('NON_JSON_VALUE');
    }

    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.length !== value.length + 1 || !ownKeys.includes('length')) {
        fail('NON_JSON_VALUE');
    }
    const ownKeySet = new Set(ownKeys);

    const parts = [];
    for (let index = 0; index < value.length; index += 1) {
        const key = String(index);
        if (!ownKeySet.has(key)) fail('NON_JSON_VALUE');
        parts.push(emit(dataDescriptor(value, key).value, ancestors));
    }

    return `[${parts.join(',')}]`;
}

function emitObject(value, ancestors) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        fail('NON_JSON_VALUE');
    }

    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== 'string')) {
        fail('NON_JSON_VALUE');
    }

    const keys = ownKeys.sort();
    const parts = [];
    for (const key of keys) {
        assertUnicode(key);
        const descriptor = dataDescriptor(value, key);
        parts.push(
            `${JSON.stringify(key)}:${emit(descriptor.value, ancestors)}`
        );
    }

    return `{${parts.join(',')}}`;
}

function emit(value, ancestors) {
    if (value === null) return 'null';
    if (typeof value === 'string') {
        assertUnicode(value);
        return JSON.stringify(value);
    }
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) fail('NON_FINITE_NUMBER');
        return JSON.stringify(value);
    }
    if (typeof value !== 'object') fail('NON_JSON_VALUE');
    if (types.isProxy(value)) fail('NON_JSON_VALUE');
    if (ancestors.has(value)) fail('CYCLIC_JSON');

    ancestors.add(value);
    try {
        return Array.isArray(value)
            ? emitArray(value, ancestors)
            : emitObject(value, ancestors);
    } finally {
        ancestors.delete(value);
    }
}

function canonicalize(value) {
    return emit(value, new WeakSet());
}

function sha256Jcs(value) {
    return createHash('sha256')
        .update(Buffer.from(canonicalize(value), 'utf8'))
        .digest('hex');
}

module.exports = { canonicalize, sha256Jcs };
