'use strict';

const { types } = require('node:util');

const APPLY_TRANSACTION_TIME_KEY = '$life_planner_apply_time';
const APPLY_TRANSACTION_TIME_VALUE = 'transaction_now_iso_v1';
const APPLY_TRANSACTION_TIME_V1 = Object.freeze({
    [APPLY_TRANSACTION_TIME_KEY]: APPLY_TRANSACTION_TIME_VALUE,
});
const APPLY_TIME_FIELDS = new Set([
    'archived_at',
    'completed_at',
    'cancelled_at',
    'confirmed_at',
]);
const MAX_DATE_MS = 8640000000000000;

function isPlainObject(value) {
    if (
        value === null ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Array.isArray(value)
    ) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function tokenKind(value) {
    if (value === null || typeof value !== 'object' || types.isProxy(value)) {
        return 'none';
    }

    const descriptor = Object.getOwnPropertyDescriptor(
        value,
        APPLY_TRANSACTION_TIME_KEY
    );
    if (!descriptor) return 'none';

    const keys = Reflect.ownKeys(value);
    if (
        isPlainObject(value) &&
        keys.length === 1 &&
        keys[0] === APPLY_TRANSACTION_TIME_KEY &&
        descriptor.enumerable &&
        Object.hasOwn(descriptor, 'value') &&
        descriptor.value === APPLY_TRANSACTION_TIME_VALUE
    ) {
        return 'exact';
    }
    return 'malformed';
}

function isApplyTransactionTimeV1(value) {
    return tokenKind(value) === 'exact';
}

function assertUnicode(value, state) {
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                state.invalid = true;
                return;
            }
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            state.invalid = true;
            return;
        }
    }
}

function inspectArray(value, context, ancestors, state) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
        state.invalid = true;
        return;
    }

    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || !keys.includes('length')) {
        state.invalid = true;
        return;
    }
    const keySet = new Set(keys);

    for (let index = 0; index < value.length; index += 1) {
        const key = String(index);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
            !keySet.has(key) ||
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            state.invalid = true;
            return;
        }
        inspectValue(
            descriptor.value,
            context === 'effects' ? 'effect' : 'nested',
            ancestors,
            state
        );
    }
}

function inspectObject(value, context, ancestors, state) {
    if (!isPlainObject(value)) {
        state.invalid = true;
        return;
    }

    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string')) {
        state.invalid = true;
        return;
    }

    if (context === 'effect') {
        const after = Object.getOwnPropertyDescriptor(value, 'after');
        if (
            !after ||
            !after.enumerable ||
            !Object.hasOwn(after, 'value') ||
            !isPlainObject(after.value)
        ) {
            state.invalid = true;
            return;
        }
    }

    for (const key of keys) {
        assertUnicode(key, state);
        if (state.invalid) return;

        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            state.invalid = true;
            return;
        }

        let childContext = 'nested';
        if (context === 'effect' && key === 'after') childContext = 'after';
        else if (context === 'after' && APPLY_TIME_FIELDS.has(key)) {
            childContext = 'allowed-token';
        }
        inspectValue(descriptor.value, childContext, ancestors, state);
    }
}

function inspectValue(value, context, ancestors, state) {
    if (context === 'effect' && !isPlainObject(value)) {
        state.invalid = true;
        return;
    }
    if (context === 'effect') {
        const after = Object.getOwnPropertyDescriptor(value, 'after');
        if (
            !after ||
            !after.enumerable ||
            !Object.hasOwn(after, 'value') ||
            !isPlainObject(after.value)
        ) {
            state.invalid = true;
            return;
        }
    }
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {
        assertUnicode(value, state);
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) state.invalid = true;
        return;
    }
    if (typeof value !== 'object' || types.isProxy(value)) {
        state.invalid = true;
        return;
    }

    const kind = tokenKind(value);
    if (kind === 'malformed') {
        state.malformed = true;
        return;
    }
    if (kind === 'exact') {
        if (context !== 'allowed-token') state.forbidden = true;
        return;
    }

    if (ancestors.has(value)) {
        state.invalid = true;
        return;
    }
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            inspectArray(value, context, ancestors, state);
        } else {
            inspectObject(value, context, ancestors, state);
        }
    } finally {
        ancestors.delete(value);
    }
}

function assertSymbolicEffectTimestamps(effects) {
    const state = { invalid: false, malformed: false, forbidden: false };

    if (
        types.isProxy(effects) ||
        !Array.isArray(effects) ||
        Object.getPrototypeOf(effects) !== Array.prototype
    ) {
        throw new Error('INVALID_EFFECTS');
    }

    inspectValue(effects, 'effects', new WeakSet(), state);
    if (state.invalid) throw new Error('INVALID_EFFECTS');
    if (state.malformed) throw new Error('INVALID_SYMBOLIC_TIME');
    if (state.forbidden) throw new Error('SYMBOLIC_TIME_FIELD_NOT_ALLOWED');
}

function cloneWithApplyTime(value, transactionIso) {
    if (isApplyTransactionTimeV1(value)) return transactionIso;
    if (value === null || typeof value !== 'object') return value;

    if (Array.isArray(value)) {
        const output = [];
        for (let index = 0; index < value.length; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(
                value,
                String(index)
            );
            output.push(cloneWithApplyTime(descriptor.value, transactionIso));
        }
        return output;
    }

    const output =
        Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        Object.defineProperty(output, key, {
            configurable: true,
            enumerable: true,
            writable: true,
            value: cloneWithApplyTime(descriptor.value, transactionIso),
        });
    }
    return output;
}

function materializeApplyTimestamps({ effects, transactionNowMs } = {}) {
    assertSymbolicEffectTimestamps(effects);
    if (
        !Number.isSafeInteger(transactionNowMs) ||
        Math.abs(transactionNowMs) > MAX_DATE_MS
    ) {
        throw new Error('INVALID_TRANSACTION_TIME');
    }

    const transactionIso = new Date(transactionNowMs).toISOString();
    return cloneWithApplyTime(effects, transactionIso);
}

module.exports = {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
    assertSymbolicEffectTimestamps,
    materializeApplyTimestamps,
};
