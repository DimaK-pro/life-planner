'use strict';

const { QueryTypes } = require('sequelize');
const { types } = require('node:util');
const { canonicalize } = require('./domain/canonical-json');
const { getConfig } = require('../../config/config');
const crypto = require('node:crypto');
const {
    decodeSubscriptionKey,
    encryptSubscription,
    decryptSubscription,
} = require('./push/crypto');

function freezeTree(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

const PLANNER_MIGRATIONS = Object.freeze([
    '20260901000001-add-life-planner-scope-columns.js',
    '20260901000002-create-schedule-blocks.js',
    '20260901000003-create-life-planner-receipt-index.js',
    '20260901000004-create-web-push-subscriptions.js',
]);

let readinessSnapshot = null;

function failure(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function readQuotedToken(sql, start) {
    const opening = sql[start];
    const closing = opening === '[' ? ']' : opening;
    let content = '';
    let raw = opening;

    for (let index = start + 1; index < sql.length; index += 1) {
        const character = sql[index];
        raw += character;
        if (character !== closing) {
            content += character;
            continue;
        }
        if (sql[index + 1] === closing) {
            raw += sql[index + 1];
            content += closing;
            index += 1;
            continue;
        }
        return {
            end: index,
            value: /^[A-Za-z_][A-Za-z0-9_]*$/.test(content) ? content : raw,
        };
    }

    throw failure('PLANNER_SCHEMA_UNPARSABLE');
}

function normalizeSql(value) {
    const sql = String(value);
    let normalized = '';
    let insideStringLiteral = false;
    let pendingSpace = false;

    for (let index = 0; index < sql.length; index += 1) {
        const character = sql[index];
        if (insideStringLiteral) {
            normalized += character;
            if (character === "'") {
                if (sql[index + 1] === "'") {
                    normalized += sql[index + 1];
                    index += 1;
                } else {
                    insideStringLiteral = false;
                }
            }
            continue;
        }
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            pendingSpace = normalized.length > 0;
            index = comment;
            continue;
        }
        if (character === "'") {
            if (pendingSpace && normalized.length > 0) normalized += ' ';
            pendingSpace = false;
            insideStringLiteral = true;
            normalized += character;
            continue;
        }
        if (character === '"' || character === '`' || character === '[') {
            const token = readQuotedToken(sql, index);
            if (pendingSpace && normalized.length > 0) normalized += ' ';
            pendingSpace = false;
            normalized += token.value;
            index = token.end;
            continue;
        }
        if (/\s/.test(character)) {
            pendingSpace = normalized.length > 0;
            continue;
        }
        if (pendingSpace) normalized += ' ';
        pendingSpace = false;
        normalized += character;
    }

    return normalized.trim();
}

function quotedEnd(sql, start) {
    const opening = sql[start];
    const closing = opening === '[' ? ']' : opening;
    for (let index = start + 1; index < sql.length; index += 1) {
        if (sql[index] !== closing) continue;
        if (sql[index + 1] === closing) {
            index += 1;
            continue;
        }
        return index;
    }
    throw failure('PLANNER_SCHEMA_UNPARSABLE');
}

function commentEnd(sql, start) {
    if (sql.slice(start, start + 2) === '--') {
        const newline = sql.indexOf('\n', start + 2);
        return newline === -1 ? sql.length - 1 : newline;
    }
    if (sql.slice(start, start + 2) === '/*') {
        const closing = sql.indexOf('*/', start + 2);
        if (closing === -1) throw failure('PLANNER_SCHEMA_UNPARSABLE');
        return closing + 1;
    }
    return null;
}

function skipSqlTrivia(sql, start) {
    let index = start;
    while (index < sql.length) {
        while (/\s/.test(sql[index] ?? '')) index += 1;
        const comment = commentEnd(sql, index);
        if (comment === null) break;
        index = comment + 1;
    }
    return index;
}

function isQuote(character) {
    return (
        character === "'" ||
        character === '"' ||
        character === '`' ||
        character === '['
    );
}

function sqlOutsideQuotedTokens(value) {
    const sql = String(value ?? '');
    let result = '';
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            result += ' ';
            index = comment;
            continue;
        }
        if (sql[index] === "'") {
            result += ' ';
            index = quotedEnd(sql, index);
            continue;
        }
        if (sql[index] === '"' || sql[index] === '`' || sql[index] === '[') {
            const token = readQuotedToken(sql, index);
            result += /^[A-Za-z_][A-Za-z0-9_]*$/.test(token.value)
                ? token.value
                : ' identifier ';
            index = token.end;
            continue;
        }
        result += sql[index];
    }
    return result;
}

function sqlOutsideQuotesAndComments(value) {
    const sql = String(value ?? '');
    let result = '';
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            result += ' ';
            index = comment;
            continue;
        }
        if (isQuote(sql[index])) {
            result += ' ';
            index = quotedEnd(sql, index);
            continue;
        }
        result += sql[index];
    }
    return result;
}

function sqlFromFirstUnquotedParenthesis(value) {
    const sql = String(value ?? '');
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment;
            continue;
        }
        if (isQuote(sql[index])) {
            index = quotedEnd(sql, index);
            continue;
        }
        if (sql[index] === '(') return sql.slice(index);
    }
    return '';
}

function splitTopLevelDefinitions(tableSql) {
    const sql = String(tableSql ?? '');
    let opening = -1;
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment;
            continue;
        }
        if (isQuote(sql[index])) {
            index = quotedEnd(sql, index);
            continue;
        }
        if (sql[index] === '(') {
            opening = index;
            break;
        }
    }
    if (opening === -1) throw failure('PLANNER_SCHEMA_UNPARSABLE');

    const definitions = [];
    let depth = 0;
    let start = opening + 1;
    for (let index = start; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment;
            continue;
        }
        if (isQuote(sql[index])) {
            index = quotedEnd(sql, index);
            continue;
        }
        if (sql[index] === '(') {
            depth += 1;
            continue;
        }
        if (sql[index] === ')') {
            if (depth > 0) {
                depth -= 1;
                continue;
            }
            const definition = sql.slice(start, index).trim();
            if (definition) definitions.push(definition);
            return definitions;
        }
        if (sql[index] === ',' && depth === 0) {
            const definition = sql.slice(start, index).trim();
            if (definition) definitions.push(definition);
            start = index + 1;
        }
    }

    throw failure('PLANNER_SCHEMA_UNPARSABLE');
}

function leadingDefinitionIdentifier(definition) {
    const sql = String(definition ?? '');
    let index = 0;
    while (index < sql.length) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment + 1;
            continue;
        }
        if (/\s/.test(sql[index])) {
            index += 1;
            continue;
        }
        if (sql[index] === '"' || sql[index] === '`' || sql[index] === '[') {
            const token = readQuotedToken(sql, index);
            return /^[A-Za-z_][A-Za-z0-9_]*$/.test(token.value)
                ? token.value.toLowerCase()
                : null;
        }
        const token = sql.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
        return token ? token.toLowerCase() : null;
    }
    return null;
}

function sqlReferencesAnyIdentifier(value, identifiers) {
    const sql = String(value ?? '');
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment;
            continue;
        }
        if (sql[index] === "'") {
            index = quotedEnd(sql, index);
            continue;
        }
        if (sql[index] === '"' || sql[index] === '`' || sql[index] === '[') {
            const token = readQuotedToken(sql, index);
            if (
                /^[A-Za-z_][A-Za-z0-9_]*$/.test(token.value) &&
                identifiers.has(token.value.toLowerCase())
            ) {
                return true;
            }
            index = token.end;
            continue;
        }
        const token = sql.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0];
        if (!token) continue;
        if (identifiers.has(token.toLowerCase())) return true;
        index += token.length - 1;
    }
    return false;
}

function sqlAfterKeyword(value, keyword) {
    const sql = String(value ?? '');
    const expected = keyword.toUpperCase();
    for (let index = 0; index < sql.length; index += 1) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment;
            continue;
        }
        if (isQuote(sql[index])) {
            index = quotedEnd(sql, index);
            continue;
        }
        if (
            sql.slice(index, index + expected.length).toUpperCase() ===
                expected &&
            !/[A-Za-z0-9_]/.test(sql[index - 1] ?? '') &&
            !/[A-Za-z0-9_]/.test(sql[index + expected.length] ?? '')
        ) {
            return sql.slice(index + expected.length);
        }
    }
    return null;
}

function extractCheckBodies(tableSql) {
    const sql = String(tableSql ?? '');
    const bodies = [];
    let index = 0;

    while (index < sql.length) {
        const comment = commentEnd(sql, index);
        if (comment !== null) {
            index = comment + 1;
            continue;
        }
        if (isQuote(sql[index])) {
            index = quotedEnd(sql, index) + 1;
            continue;
        }
        if (
            sql.slice(index, index + 5).toUpperCase() !== 'CHECK' ||
            /[A-Za-z0-9_]/.test(sql[index - 1] ?? '') ||
            /[A-Za-z0-9_]/.test(sql[index + 5] ?? '')
        ) {
            index += 1;
            continue;
        }

        const open = skipSqlTrivia(sql, index + 5);
        if (sql[open] !== '(') {
            index += 5;
            continue;
        }

        let depth = 1;
        let cursor = open + 1;
        for (; cursor < sql.length && depth > 0; cursor += 1) {
            const nestedComment = commentEnd(sql, cursor);
            if (nestedComment !== null) {
                cursor = nestedComment;
                continue;
            }
            if (isQuote(sql[cursor])) {
                cursor = quotedEnd(sql, cursor);
            } else if (sql[cursor] === '(') {
                depth += 1;
            } else if (sql[cursor] === ')') {
                depth -= 1;
            }
        }
        if (depth !== 0) throw failure('PLANNER_SCHEMA_UNPARSABLE');
        bodies.push(normalizeSql(sql.slice(open + 1, cursor - 1)));
        index = cursor;
    }

    return bodies;
}

function projectIndexPredicate(sql) {
    const where = sqlAfterKeyword(sql, 'WHERE');
    return where === null ? null : normalizeSql(where);
}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const FOUNDATION_PLANNER_SCHEMA_V1 = freezeTree({
    tables: {
        tasks: {
            columns: {
                planner_revision: {
                    type: 'INTEGER',
                    notnull: 1,
                    default: '1',
                    pk: 0,
                    hidden: 0,
                },
                archived_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
                estimated_minutes: {
                    type: 'INTEGER',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
            },
            planner_column_definitions: {
                planner_revision: 'planner_revision INTEGER NOT NULL DEFAULT 1',
                archived_at: 'archived_at DATETIME',
                estimated_minutes: 'estimated_minutes INTEGER',
            },
            planner_dependent_definitions: [],
            planner_checks: [],
            planner_indexes: [],
            planner_foreign_keys: [],
        },
        projects: {
            columns: {
                archived_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
            },
            planner_column_definitions: {
                archived_at: 'archived_at DATETIME',
            },
            planner_dependent_definitions: [],
            planner_checks: [],
            planner_indexes: [],
            planner_foreign_keys: [],
        },
        goals: {
            columns: {
                archived_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
                strategy_horizon_years: {
                    type: 'INTEGER',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
            },
            planner_column_definitions: {
                archived_at: 'archived_at DATETIME',
                strategy_horizon_years: 'strategy_horizon_years INTEGER',
            },
            planner_dependent_definitions: [],
            planner_checks: [],
            planner_indexes: [],
            planner_foreign_keys: [],
        },
        areas: {
            columns: {
                archived_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: null,
                    pk: 0,
                    hidden: 0,
                },
            },
            planner_column_definitions: {
                archived_at: 'archived_at DATETIME',
            },
            planner_dependent_definitions: [],
            planner_checks: [],
            planner_indexes: [],
            planner_foreign_keys: [],
        },
        schedule_blocks: {
            columns: {
                id: {
                    type: 'INTEGER',
                    notnull: 0,
                    default: null,
                    pk: 1,
                },
                uid: { type: 'TEXT', notnull: 1, default: null, pk: 0 },
                user_id: {
                    type: 'INTEGER',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                task_id: {
                    type: 'INTEGER',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                recurrence_instance_key: {
                    type: 'TEXT',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                kind: {
                    type: 'TEXT',
                    notnull: 1,
                    default: "'task'",
                    pk: 0,
                },
                start_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                end_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                state: {
                    type: 'TEXT',
                    notnull: 1,
                    default: "'scheduled'",
                    pk: 0,
                },
                outcome: {
                    type: 'TEXT',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                lock_policy: {
                    type: 'TEXT',
                    notnull: 1,
                    default: "'flexible'",
                    pk: 0,
                },
                notification_mode: {
                    type: 'TEXT',
                    notnull: 1,
                    default: "'default'",
                    pk: 0,
                },
                reminder_for_start_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                reminder_due_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                reminder_status: {
                    type: 'TEXT',
                    notnull: 1,
                    default: "'not_eligible'",
                    pk: 0,
                },
                reminder_attempt_id: {
                    type: 'TEXT',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                reminder_attempting_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                reminder_attempted_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                reminder_failure_reason: {
                    type: 'TEXT',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                version: {
                    type: 'INTEGER',
                    notnull: 1,
                    default: '1',
                    pk: 0,
                },
                created_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: 'CURRENT_TIMESTAMP',
                    pk: 0,
                },
                updated_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: 'CURRENT_TIMESTAMP',
                    pk: 0,
                },
                cancelled_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
            },
            column_order: [
                'id',
                'uid',
                'user_id',
                'task_id',
                'recurrence_instance_key',
                'kind',
                'start_at',
                'end_at',
                'state',
                'outcome',
                'lock_policy',
                'notification_mode',
                'reminder_for_start_at',
                'reminder_due_at',
                'reminder_status',
                'reminder_attempt_id',
                'reminder_attempting_at',
                'reminder_attempted_at',
                'reminder_failure_reason',
                'version',
                'created_at',
                'updated_at',
                'cancelled_at',
            ],
            autoincrement: true,
            checks: [
                "kind IN ('task','fixed_event','rest')",
                "state IN ('scheduled','cancelled')",
                "outcome IS NULL OR outcome IN ('done','not_done')",
                "lock_policy IN ('flexible','protected','locked')",
                "notification_mode IN ('default','muted')",
                "reminder_status IN ('not_eligible','muted','pending','attempting','sent','failed')",
                "typeof(version)='integer' AND version >= 1",
                "strftime('%s',start_at) IS NOT NULL AND strftime('%s',end_at) IS NOT NULL AND CAST(strftime('%s',end_at) AS INTEGER)-CAST(strftime('%s',start_at) AS INTEGER) BETWEEN 60 AND 86400",
                "strftime('%f',start_at)='00.000' AND strftime('%f',end_at)='00.000'",
                "(state='scheduled' AND cancelled_at IS NULL) OR (state='cancelled' AND cancelled_at IS NOT NULL AND outcome IS NULL)",
                'reminder_attempted_at IS NULL OR reminder_attempt_id IS NOT NULL',
            ],
        },
    },
    indexes: {
        schedule_blocks_uid_unique: {
            unique: 1,
            partial: 0,
            columns: ['uid'],
            key_shape: [{ name: 'uid', coll: 'BINARY', desc: 0 }],
            predicate: null,
        },
        schedule_blocks_user_task_occurrence_unique: {
            unique: 1,
            partial: 1,
            columns: ['user_id', 'task_id', 'recurrence_instance_key'],
            key_shape: [
                { name: 'user_id', coll: 'BINARY', desc: 0 },
                { name: 'task_id', coll: 'BINARY', desc: 0 },
                {
                    name: 'recurrence_instance_key',
                    coll: 'BINARY',
                    desc: 0,
                },
            ],
            predicate: 'recurrence_instance_key IS NOT NULL',
        },
        schedule_blocks_user_state_range: {
            unique: 0,
            partial: 0,
            columns: ['user_id', 'state', 'start_at', 'end_at'],
            key_shape: [
                { name: 'user_id', coll: 'BINARY', desc: 0 },
                { name: 'state', coll: 'BINARY', desc: 0 },
                { name: 'start_at', coll: 'BINARY', desc: 0 },
                { name: 'end_at', coll: 'BINARY', desc: 0 },
            ],
            predicate: null,
        },
        schedule_blocks_task_state_end: {
            unique: 0,
            partial: 0,
            columns: ['task_id', 'state', 'end_at'],
            key_shape: [
                { name: 'task_id', coll: 'BINARY', desc: 0 },
                { name: 'state', coll: 'BINARY', desc: 0 },
                { name: 'end_at', coll: 'BINARY', desc: 0 },
            ],
            predicate: null,
        },
        schedule_blocks_reminder_claim: {
            unique: 0,
            partial: 1,
            columns: ['reminder_status', 'reminder_due_at', 'start_at'],
            key_shape: [
                { name: 'reminder_status', coll: 'BINARY', desc: 0 },
                { name: 'reminder_due_at', coll: 'BINARY', desc: 0 },
                { name: 'start_at', coll: 'BINARY', desc: 0 },
            ],
            predicate: "reminder_status IN ('pending','attempting')",
        },
        life_planner_receipt_actor_resource_uid_unique: {
            unique: 1,
            partial: 1,
            columns: ['actor_user_id', 'resource_type', 'resource_uid'],
            key_shape: [
                { name: 'actor_user_id', coll: 'BINARY', desc: 0 },
                { name: 'resource_type', coll: 'BINARY', desc: 0 },
                { name: 'resource_uid', coll: 'BINARY', desc: 0 },
            ],
            predicate: "resource_type = 'life_planner_receipt'",
        },
    },
    foreign_keys: {
        schedule_blocks: {
            user_id: {
                table: 'users',
                to: 'id',
                on_update: 'CASCADE',
                on_delete: 'RESTRICT',
            },
            task_id: {
                table: 'tasks',
                to: 'id',
                on_update: 'CASCADE',
                on_delete: 'RESTRICT',
            },
        },
    },
    integrity: ['ok'],
});
const EXPECTED_PLANNER_SCHEMA_V1 = freezeTree({
    ...FOUNDATION_PLANNER_SCHEMA_V1,
    tables: {
        ...FOUNDATION_PLANNER_SCHEMA_V1.tables,
        web_push_subscriptions: {
            column_order: [
                'id',
                'uid',
                'user_id',
                'endpoint_hash',
                'subscription_ciphertext',
                'subscription_iv',
                'subscription_auth_tag',
                'crypto_version',
                'version',
                'revoked_at',
                'created_at',
                'updated_at',
            ],
            columns: {
                id: { type: 'INTEGER', notnull: 0, default: null, pk: 1 },
                uid: { type: 'CHAR(36)', notnull: 1, default: null, pk: 0 },
                user_id: { type: 'INTEGER', notnull: 1, default: null, pk: 0 },
                endpoint_hash: {
                    type: 'CHAR(64)',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                subscription_ciphertext: {
                    type: 'TEXT',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                subscription_iv: {
                    type: 'CHAR(16)',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                subscription_auth_tag: {
                    type: 'CHAR(24)',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                crypto_version: {
                    type: 'INTEGER',
                    notnull: 1,
                    default: '1',
                    pk: 0,
                },
                version: { type: 'INTEGER', notnull: 1, default: '1', pk: 0 },
                revoked_at: {
                    type: 'DATETIME',
                    notnull: 0,
                    default: 'NULL',
                    pk: 0,
                },
                created_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
                updated_at: {
                    type: 'DATETIME',
                    notnull: 1,
                    default: null,
                    pk: 0,
                },
            },
            autoincrement: true,
            checks: ['crypto_version = 1', 'version >= 1'],
        },
    },
    indexes: {
        ...FOUNDATION_PLANNER_SCHEMA_V1.indexes,
        web_push_subscriptions_uid_unique: {
            unique: 1,
            partial: 0,
            columns: ['uid'],
            key_shape: [{ name: 'uid', coll: 'BINARY', desc: 0 }],
            predicate: null,
        },
        web_push_subscriptions_owner_active_endpoint_unique: {
            unique: 1,
            partial: 1,
            columns: ['user_id', 'endpoint_hash'],
            key_shape: [
                { name: 'user_id', coll: 'BINARY', desc: 0 },
                { name: 'endpoint_hash', coll: 'BINARY', desc: 0 },
            ],
            predicate: 'revoked_at IS NULL',
        },
        web_push_subscriptions_owner_active: {
            unique: 0,
            partial: 0,
            columns: ['user_id', 'revoked_at', 'uid'],
            key_shape: [
                { name: 'user_id', coll: 'BINARY', desc: 0 },
                { name: 'revoked_at', coll: 'BINARY', desc: 0 },
                { name: 'uid', coll: 'BINARY', desc: 0 },
            ],
            predicate: null,
        },
        life_planner_external_receipt_actor_resource_uid_unique: {
            unique: 1,
            partial: 1,
            columns: ['actor_user_id', 'resource_type', 'resource_uid'],
            key_shape: [
                { name: 'actor_user_id', coll: 'BINARY', desc: 0 },
                { name: 'resource_type', coll: 'BINARY', desc: 0 },
                { name: 'resource_uid', coll: 'BINARY', desc: 0 },
            ],
            predicate: "resource_type = 'life_planner_external_receipt'",
        },
    },
    foreign_keys: {
        ...FOUNDATION_PLANNER_SCHEMA_V1.foreign_keys,
        web_push_subscriptions: {
            user_id: {
                table: 'users',
                to: 'id',
                on_update: 'CASCADE',
                on_delete: 'RESTRICT',
            },
        },
    },
});

function unwrapRows(result) {
    if (
        Array.isArray(result) &&
        result.length === 2 &&
        Array.isArray(result[0])
    ) {
        return result[0];
    }
    return result;
}

async function selectRows(sequelize, sql, options = {}) {
    const result = await sequelize.query(sql, {
        ...options,
        type: QueryTypes.SELECT,
    });
    return unwrapRows(result);
}

const firstValue = (row) => Object.values(row ?? {})[0];

async function readSqliteRuntimeFacts(sequelize) {
    const [version, foreign, journal, synchronous, busy, migrations, drift] =
        await Promise.all([
            selectRows(sequelize, 'SELECT sqlite_version() AS sqlite_version'),
            selectRows(sequelize, 'PRAGMA foreign_keys'),
            selectRows(sequelize, 'PRAGMA journal_mode'),
            selectRows(sequelize, 'PRAGMA synchronous'),
            selectRows(sequelize, 'PRAGMA busy_timeout'),
            selectRows(
                sequelize,
                "SELECT name FROM SequelizeMeta WHERE name LIKE '20260901%' ORDER BY name ASC"
            ),
            selectRows(
                sequelize,
                'SELECT COUNT(*) AS ordinary_task_completion_mismatches FROM tasks WHERE habit_mode=0 AND ((status=2 AND completed_at IS NULL) OR (status<>2 AND completed_at IS NOT NULL))'
            ),
        ]);

    return Object.freeze({
        sqliteVersion: String(version?.[0]?.sqlite_version),
        foreignKeys: Number(firstValue(foreign?.[0])),
        journalMode: String(firstValue(journal?.[0])).toLowerCase(),
        synchronous: Number(firstValue(synchronous?.[0])),
        busyTimeout: Number(firstValue(busy?.[0])),
        ordinaryTaskCompletionMismatches: Number(firstValue(drift?.[0])),
        migrations: Object.freeze(
            Array.isArray(migrations) ? migrations.map((row) => row.name) : []
        ),
    });
}

async function inspectPlannerSchema(sequelize) {
    const snapshot = {
        tables: {},
        indexes: Object.create(null),
        foreign_keys: Object.fromEntries(
            Object.keys(EXPECTED_PLANNER_SCHEMA_V1.foreign_keys).map(
                (table) => [table, Object.create(null)]
            )
        ),
        integrity: [],
    };

    for (const [table, definition] of Object.entries(
        EXPECTED_PLANNER_SCHEMA_V1.tables
    )) {
        const rows = await selectRows(
            sequelize,
            `PRAGMA table_xinfo('${table}')`
        );
        const columns = Object.create(null);
        const actualRows = [...rows].sort(
            (left, right) => Number(left.cid) - Number(right.cid)
        );
        const projectedRows = definition.column_order
            ? actualRows
            : actualRows.filter((row) =>
                  Object.hasOwn(definition.columns, row.name)
              );
        for (const row of projectedRows) {
            columns[row.name] = {
                type: String(row.type).toUpperCase(),
                notnull: Number(row.notnull),
                default: row.dflt_value,
            };
            if (
                definition.column_order ||
                definition.planner_column_definitions
            ) {
                columns[row.name].pk = Number(row.pk);
            }
            if (definition.planner_column_definitions) {
                columns[row.name].hidden = Number(row.hidden);
            } else if (Number(row.hidden) !== 0) {
                columns[row.name].hidden = Number(row.hidden);
            }
        }

        snapshot.tables[table] = { columns };
        if (definition.column_order) {
            snapshot.tables[table].column_order = actualRows.map(
                (row) => row.name
            );
        }
        let tableSql = null;
        if (definition.checks || definition.planner_column_definitions) {
            const catalogRows = await selectRows(
                sequelize,
                "SELECT sql FROM sqlite_master WHERE type='table' AND name=:table",
                { replacements: { table } }
            );
            tableSql = catalogRows?.[0]?.sql;
        }
        if (definition.checks) {
            const expectedSpellings = new Map(
                definition.checks.map((check) => [normalizeSql(check), check])
            );
            snapshot.tables[table].checks = extractCheckBodies(tableSql).map(
                (body) => expectedSpellings.get(body) ?? body
            );
            const structuralSql = sqlOutsideQuotedTokens(tableSql);
            snapshot.tables[table].autoincrement =
                /\bid\s+INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/i.test(
                    structuralSql
                );
            const constraintSql = sqlOutsideQuotesAndComments(tableSql);
            if (/\bCOLLATE\b/i.test(constraintSql)) {
                snapshot.tables[table].explicit_collation = true;
            }
            if (/\bON\s+CONFLICT\b/i.test(constraintSql)) {
                snapshot.tables[table].explicit_on_conflict = true;
            }
            if (/\bDEFERRABLE\b/i.test(constraintSql)) {
                snapshot.tables[table].explicit_deferrable = true;
            }
            if (/\bINITIALLY\b/i.test(constraintSql)) {
                snapshot.tables[table].explicit_initially = true;
            }
            if (/\bMATCH\b/i.test(constraintSql)) {
                snapshot.tables[table].explicit_match = true;
            }
        }
        if (definition.planner_column_definitions) {
            const plannerFields = new Set(
                Object.keys(definition.planner_column_definitions).map((name) =>
                    name.toLowerCase()
                )
            );
            const plannerColumnDefinitions = Object.create(null);
            const plannerDependentDefinitions = [];
            for (const segment of splitTopLevelDefinitions(tableSql)) {
                const name = leadingDefinitionIdentifier(segment);
                if (name !== null && plannerFields.has(name)) {
                    plannerColumnDefinitions[name] = normalizeSql(segment);
                } else if (sqlReferencesAnyIdentifier(segment, plannerFields)) {
                    plannerDependentDefinitions.push(normalizeSql(segment));
                }
            }
            snapshot.tables[table].planner_column_definitions =
                plannerColumnDefinitions;
            snapshot.tables[table].planner_dependent_definitions =
                plannerDependentDefinitions;
            snapshot.tables[table].planner_checks = extractCheckBodies(
                tableSql
            ).filter((body) => sqlReferencesAnyIdentifier(body, plannerFields));

            const plannerIndexes = [];
            const indexes = await selectRows(
                sequelize,
                `PRAGMA index_list('${table}')`
            );
            for (const index of indexes) {
                const name = String(index.name);
                const escapedName = name.replaceAll("'", "''");
                const indexColumns = await selectRows(
                    sequelize,
                    `PRAGMA index_info('${escapedName}')`
                );
                const columns = [...indexColumns]
                    .sort(
                        (left, right) =>
                            Number(left.seqno) - Number(right.seqno)
                    )
                    .map((row) => row.name);
                const catalogRows = await selectRows(
                    sequelize,
                    "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
                    { replacements: { name } }
                );
                const indexSql = catalogRows?.[0]?.sql;
                const touchesPlannerField =
                    columns.some(
                        (column) =>
                            typeof column === 'string' &&
                            plannerFields.has(column.toLowerCase())
                    ) ||
                    sqlReferencesAnyIdentifier(
                        sqlFromFirstUnquotedParenthesis(indexSql),
                        plannerFields
                    );
                if (!touchesPlannerField) continue;
                plannerIndexes.push({
                    name,
                    unique: Number(index.unique),
                    origin: String(index.origin),
                    partial: Number(index.partial),
                    columns,
                });
            }
            plannerIndexes.sort((left, right) =>
                compareText(left.name, right.name)
            );
            snapshot.tables[table].planner_indexes = plannerIndexes;

            const foreignKeys = await selectRows(
                sequelize,
                `PRAGMA foreign_key_list('${table}')`
            );
            snapshot.tables[table].planner_foreign_keys = foreignKeys
                .filter(
                    (row) =>
                        typeof row.from === 'string' &&
                        plannerFields.has(row.from.toLowerCase())
                )
                .map((row) => ({
                    id: Number(row.id),
                    seq: Number(row.seq),
                    from: row.from,
                    table: row.table,
                    to: row.to,
                    on_update: String(row.on_update).toUpperCase(),
                    on_delete: String(row.on_delete).toUpperCase(),
                    match: String(row.match).toUpperCase(),
                }))
                .sort(
                    (left, right) => left.id - right.id || left.seq - right.seq
                );
        }
    }

    const actualPlannerIndexes = [];
    for (const table of [
        'schedule_blocks',
        'web_push_subscriptions',
        'actions',
    ]) {
        const indexes = await selectRows(
            sequelize,
            `PRAGMA index_list('${table}')`
        );
        for (const index of indexes) {
            const name = String(index.name);
            if (
                table === 'actions' &&
                !name.toLowerCase().startsWith('life_planner_')
            ) {
                continue;
            }
            actualPlannerIndexes.push({ table, index });
        }
    }
    actualPlannerIndexes.sort((left, right) =>
        compareText(String(left.index.name), String(right.index.name))
    );

    for (const { index } of actualPlannerIndexes) {
        const name = String(index.name);
        const columns = await selectRows(
            sequelize,
            `PRAGMA index_info('${name.replaceAll("'", "''")}')`
        );
        const extendedColumns = await selectRows(
            sequelize,
            `PRAGMA index_xinfo('${name.replaceAll("'", "''")}')`
        );
        const catalogRows = await selectRows(
            sequelize,
            "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
            { replacements: { name } }
        );
        const actualPredicate = projectIndexPredicate(catalogRows?.[0]?.sql);
        const expectedPredicate = Object.hasOwn(
            EXPECTED_PLANNER_SCHEMA_V1.indexes,
            name
        )
            ? EXPECTED_PLANNER_SCHEMA_V1.indexes[name].predicate
            : null;
        snapshot.indexes[name] = {
            unique: Number(index.unique),
            partial: Number(index.partial),
            columns: [...columns]
                .sort((left, right) => Number(left.seqno) - Number(right.seqno))
                .map((row) => row.name),
            key_shape: [...extendedColumns]
                .filter((row) => Number(row.key) === 1)
                .sort((left, right) => Number(left.seqno) - Number(right.seqno))
                .map((row) => ({
                    name: row.name,
                    coll: row.coll,
                    desc: Number(row.desc),
                })),
            predicate:
                actualPredicate !== null &&
                expectedPredicate !== null &&
                actualPredicate === normalizeSql(expectedPredicate)
                    ? expectedPredicate
                    : actualPredicate,
        };
    }

    for (const table of Object.keys(snapshot.foreign_keys)) {
        const foreignKeys = await selectRows(
            sequelize,
            `PRAGMA foreign_key_list('${table}')`
        );
        const duplicateForeignKeys = [];
        for (const row of foreignKeys) {
            const projected = {
                table: row.table,
                to: row.to,
                on_update: String(row.on_update).toUpperCase(),
                on_delete: String(row.on_delete).toUpperCase(),
            };
            if (Object.hasOwn(snapshot.foreign_keys[table], row.from)) {
                duplicateForeignKeys.push({ from: row.from, ...projected });
            } else {
                snapshot.foreign_keys[table][row.from] = projected;
            }
        }
        if (duplicateForeignKeys.length > 0) {
            snapshot.foreign_keys[table].__duplicates = duplicateForeignKeys;
        }
    }

    const integrity = await selectRows(sequelize, 'PRAGMA integrity_check');
    snapshot.integrity = integrity.map((row) => String(firstValue(row)));
    return freezeTree(snapshot);
}

function readPushConfig(env) {
    const raw = env.WEB_PUSH_ENABLED;
    if (raw !== undefined && raw !== 'true' && raw !== 'false')
        throw new Error('WEB_PUSH_ENABLED');
    const enabled = raw === 'true';
    return Object.freeze({
        enabled,
        publicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY || '',
        privateKey: env.WEB_PUSH_VAPID_PRIVATE_KEY || '',
        subject: env.WEB_PUSH_VAPID_SUBJECT || '',
        subscriptionKey: env.WEB_PUSH_SUBSCRIPTION_KEY || '',
        allowedHosts: Object.freeze(
            (env.WEB_PUSH_ALLOWED_HOSTS || '')
                .split(',')
                .map((value) => value.trim().toLowerCase())
                .filter(Boolean)
        ),
    });
}
function decodeBase64Url(value, code) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value))
        throw new Error(code);
    return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}
function validateVapidPair(publicKey, privateKey) {
    const suppliedPublic = decodeBase64Url(
            publicKey,
            'WEB_PUSH_VAPID_PUBLIC_KEY'
        ),
        suppliedPrivate = decodeBase64Url(
            privateKey,
            'WEB_PUSH_VAPID_PRIVATE_KEY'
        );
    if (suppliedPublic.length !== 65 || suppliedPrivate.length !== 32)
        throw new Error('WEB_PUSH_VAPID_KEY_LENGTH');
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(suppliedPrivate);
    const derivedPublic = ecdh.getPublicKey(undefined, 'uncompressed');
    if (!crypto.timingSafeEqual(suppliedPublic, derivedPublic))
        throw new Error('WEB_PUSH_VAPID_PAIR_MISMATCH');
}
function validateVapidSubject(value) {
    try {
        const parsed = new URL(value);
        if (parsed.protocol === 'mailto:') {
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(parsed.pathname))
                throw new Error();
            return;
        }
        if (
            parsed.protocol === 'https:' &&
            parsed.hostname &&
            parsed.username === '' &&
            parsed.password === '' &&
            parsed.hash === ''
        )
            return;
    } catch {}
    throw new Error('WEB_PUSH_VAPID_SUBJECT');
}
function validatePushReadiness(config) {
    if (!config.enabled) return Object.freeze({ enabled: false });
    if (!config.publicKey) throw new Error('WEB_PUSH_VAPID_PUBLIC_KEY');
    if (!config.privateKey) throw new Error('WEB_PUSH_VAPID_PRIVATE_KEY');
    validateVapidPair(config.publicKey, config.privateKey);
    validateVapidSubject(config.subject);
    if (config.allowedHosts.length === 0)
        throw new Error('WEB_PUSH_ALLOWED_HOSTS');
    const key = decodeSubscriptionKey(config.subscriptionKey),
        probe = {
            endpoint: 'https://push.invalid/probe',
            keys: { auth: 'a', p256dh: 'p' },
        },
        sealed = encryptSubscription(probe, key);
    if (decryptSubscription(sealed, key).endpoint !== probe.endpoint)
        throw new Error('PUSH_READINESS_FAILED');
    return Object.freeze({
        enabled: true,
        public_key_fingerprint: crypto
            .createHash('sha256')
            .update(config.publicKey)
            .digest('hex'),
        subscription_key_fingerprint: crypto
            .createHash('sha256')
            .update(key)
            .digest('hex'),
    });
}
async function probeSqliteWriteRollback(sequelize) {
    const rollbackSignal = new Error('READINESS_PROBE_ROLLBACK');
    try {
        await sequelize.transaction(async (transaction) => {
            await sequelize.query(
                'CREATE TABLE life_planner_readiness_probe (probe INTEGER NOT NULL)',
                { transaction }
            );
            await sequelize.query(
                'INSERT INTO life_planner_readiness_probe(probe) VALUES (1)',
                { transaction }
            );
            throw rollbackSignal;
        });
    } catch (error) {
        if (error !== rollbackSignal)
            throw failure('SQLITE_WRITE_ROLLBACK_FAILED');
    }

    try {
        const rows = await selectRows(
            sequelize,
            "SELECT name FROM sqlite_master WHERE type='table' AND name='life_planner_readiness_probe'"
        );
        if (rows.length !== 0) throw failure('SQLITE_WRITE_ROLLBACK_FAILED');
    } catch (error) {
        if (error?.code === 'SQLITE_WRITE_ROLLBACK_FAILED') throw error;
        throw failure('SQLITE_WRITE_ROLLBACK_FAILED');
    }
}
function assertPlannerSchemaSnapshot(snapshot) {
    try {
        if (
            canonicalize(copyJsonTree(snapshot)) ===
            canonicalize(EXPECTED_PLANNER_SCHEMA_V1)
        ) {
            return;
        }
    } catch (_error) {
        // Malformed/non-JSON snapshots are readiness mismatches too.
    }
    throw failure('PLANNER_SCHEMA_MISMATCH');
}

function copyJsonTree(value, ancestors = new WeakSet()) {
    if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean'
    ) {
        return value;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw failure('PLANNER_SCHEMA_MISMATCH');
        return value;
    }
    if (
        typeof value !== 'object' ||
        types.isProxy(value) ||
        ancestors.has(value)
    ) {
        throw failure('PLANNER_SCHEMA_MISMATCH');
    }

    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            const keys = Reflect.ownKeys(value);
            if (keys.length !== value.length + 1 || !keys.includes('length')) {
                throw failure('PLANNER_SCHEMA_MISMATCH');
            }
            const result = [];
            for (let index = 0; index < value.length; index += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(
                    value,
                    String(index)
                );
                if (
                    !descriptor?.enumerable ||
                    !Object.hasOwn(descriptor, 'value')
                ) {
                    throw failure('PLANNER_SCHEMA_MISMATCH');
                }
                result.push(copyJsonTree(descriptor.value, ancestors));
            }
            return result;
        }

        if (!isPlainDataObject(value)) {
            throw failure('PLANNER_SCHEMA_MISMATCH');
        }
        const result = Object.create(null);
        for (const key of Reflect.ownKeys(value)) {
            if (typeof key !== 'string') {
                throw failure('PLANNER_SCHEMA_MISMATCH');
            }
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (
                !descriptor?.enumerable ||
                !Object.hasOwn(descriptor, 'value')
            ) {
                throw failure('PLANNER_SCHEMA_MISMATCH');
            }
            Object.defineProperty(result, key, {
                value: copyJsonTree(descriptor.value, ancestors),
                enumerable: true,
                configurable: true,
                writable: true,
            });
        }
        return result;
    } finally {
        ancestors.delete(value);
    }
}

function isPlainDataObject(value) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null) return true;
    if (types.isProxy(prototype)) return false;
    if (Object.getPrototypeOf(prototype) !== null) return false;

    const constructor = Object.getOwnPropertyDescriptor(
        prototype,
        'constructor'
    );
    return (
        constructor !== undefined &&
        Object.hasOwn(constructor, 'value') &&
        typeof constructor.value === 'function' &&
        Function.prototype.toString.call(constructor.value) ===
            Function.prototype.toString.call(Object)
    );
}

function versionAtLeast(actual, minimum) {
    const left = actual.split('.').map(Number);
    const right = minimum.split('.').map(Number);
    for (let index = 0; index < right.length; index += 1) {
        if (left[index] !== right[index]) return left[index] > right[index];
    }
    return true;
}

function projectLifePlannerReadinessSnapshot(snapshot) {
    let projected;
    try {
        projected = copyJsonTree(snapshot);
    } catch (_error) {
        throw failure('INVALID_READINESS_SNAPSHOT');
    }

    const keys =
            projected &&
            typeof projected === 'object' &&
            !Array.isArray(projected)
                ? Object.keys(projected).sort()
                : [],
        baseKeys = ['ownerUid', 'ownerUserId', 'sqliteVersion'],
        pushKeys = ['ownerUid', 'ownerUserId', 'push', 'sqliteVersion'],
        acceptedKeys = [baseKeys, pushKeys].some(
            (expected) =>
                keys.length === expected.length &&
                keys.every((key, index) => key === expected[index])
        );
    if (
        !acceptedKeys ||
        !Number.isSafeInteger(projected.ownerUserId) ||
        projected.ownerUserId <= 0 ||
        typeof projected.ownerUid !== 'string' ||
        projected.ownerUid.trim().length === 0 ||
        projected.ownerUid.length > 255 ||
        typeof projected.sqliteVersion !== 'string' ||
        !/^\d+\.\d+\.\d+$/.test(projected.sqliteVersion) ||
        !versionAtLeast(projected.sqliteVersion, '3.42.0')
    ) {
        throw failure('INVALID_READINESS_SNAPSHOT');
    }

    const result = {
        ownerUserId: projected.ownerUserId,
        ownerUid: projected.ownerUid,
        sqliteVersion: projected.sqliteVersion,
    };
    if (!Object.hasOwn(projected, 'push')) return result;

    const push = projected.push,
        exactDisabled =
            push &&
            typeof push === 'object' &&
            !Array.isArray(push) &&
            Object.keys(push).length === 1 &&
            Object.hasOwn(push, 'enabled') &&
            push.enabled === false,
        enabledKeys = [
            'enabled',
            'public_key_fingerprint',
            'subscription_key_fingerprint',
        ],
        actualPushKeys =
            push && typeof push === 'object' && !Array.isArray(push)
                ? Object.keys(push).sort()
                : [],
        exactEnabled =
            actualPushKeys.length === enabledKeys.length &&
            actualPushKeys.every((key, index) => key === enabledKeys[index]) &&
            push.enabled === true &&
            typeof push.public_key_fingerprint === 'string' &&
            typeof push.subscription_key_fingerprint === 'string' &&
            /^[0-9a-f]{64}$/.test(push.public_key_fingerprint) &&
            /^[0-9a-f]{64}$/.test(push.subscription_key_fingerprint);
    if (!exactDisabled && !exactEnabled)
        throw failure('INVALID_READINESS_SNAPSHOT');
    result.push = exactDisabled
        ? { enabled: false }
        : {
              enabled: true,
              public_key_fingerprint: push.public_key_fingerprint,
              subscription_key_fingerprint: push.subscription_key_fingerprint,
          };
    return result;
}

function assertLifePlannerReadinessSnapshot(snapshot) {
    return freezeTree(projectLifePlannerReadinessSnapshot(snapshot));
}

async function assertLifePlannerReadiness({
    sequelize,
    User,
    readRuntimeFacts = readSqliteRuntimeFacts,
    inspectSchema = inspectPlannerSchema,
    probeWriteRollback = probeSqliteWriteRollback,
}) {
    const facts = await readRuntimeFacts(sequelize);
    if (
        typeof facts?.sqliteVersion !== 'string' ||
        !/^\d+\.\d+\.\d+$/.test(facts.sqliteVersion) ||
        !versionAtLeast(facts.sqliteVersion, '3.42.0')
    ) {
        throw failure('SQLITE_VERSION_UNSUPPORTED');
    }
    if (
        facts.foreignKeys !== 1 ||
        facts.journalMode !== 'wal' ||
        facts.synchronous !== 2 ||
        facts.busyTimeout !== 5000
    ) {
        throw failure('SQLITE_RUNTIME_MISMATCH');
    }
    if (
        !Number.isInteger(facts.ordinaryTaskCompletionMismatches) ||
        facts.ordinaryTaskCompletionMismatches !== 0
    ) {
        throw failure('TASK_COMPLETION_INVARIANT_MISMATCH');
    }
    let migrationsMatch = false;
    try {
        migrationsMatch =
            Array.isArray(facts.migrations) &&
            canonicalize(facts.migrations) === canonicalize(PLANNER_MIGRATIONS);
    } catch (_error) {
        migrationsMatch = false;
    }
    if (!migrationsMatch) throw failure('PLANNER_MIGRATIONS_MISMATCH');

    assertPlannerSchemaSnapshot(await inspectSchema(sequelize));
    await probeWriteRollback(sequelize);
    if ((await User.count()) !== 1) throw failure('OWNER_COUNT_NOT_ONE');
    const owner = await User.findOne({ attributes: ['id', 'uid'] });
    if (!owner) throw failure('OWNER_COUNT_NOT_ONE');
    const snapshot = {
        ownerUserId: owner.id,
        ownerUid: owner.uid,
        sqliteVersion: facts.sqliteVersion,
    };
    try {
        assertLifePlannerReadinessSnapshot(snapshot);
    } catch (_error) {
        throw failure('OWNER_PRINCIPAL_INVALID');
    }
    return Object.freeze(snapshot);
}

function setLifePlannerReadiness(snapshot) {
    readinessSnapshot = assertLifePlannerReadinessSnapshot(snapshot);
}

function clearLifePlannerReadiness() {
    readinessSnapshot = null;
}

function getLifePlannerReadiness() {
    return readinessSnapshot;
}

function resetLifePlannerReadinessForTests() {
    if (getConfig().environment !== 'test') {
        throw failure('TEST_ONLY_READINESS_RESET');
    }
    clearLifePlannerReadiness();
}

function requireLifePlannerReady(_req, res, next) {
    return readinessSnapshot
        ? next()
        : res.status(503).json({ code: 'NOT_READY' });
}

module.exports = {
    EXPECTED_PLANNER_SCHEMA_V1,
    PLANNER_MIGRATIONS,
    readSqliteRuntimeFacts,
    inspectPlannerSchema,
    assertPlannerSchemaSnapshot,
    assertLifePlannerReadiness,
    assertLifePlannerReadinessSnapshot,
    setLifePlannerReadiness,
    clearLifePlannerReadiness,
    getLifePlannerReadiness,
    resetLifePlannerReadinessForTests,
    requireLifePlannerReady,
    readPushConfig,
    validatePushReadiness,
    probeSqliteWriteRollback,
};
