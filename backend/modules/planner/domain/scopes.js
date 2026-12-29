'use strict';
const { canonicalize, sha256Jcs } = require('./canonical-json');
const { PlannerError } = require('./errors');
const SCOPE_FIELDS = Object.freeze({
    project: [
        'uid',
        'name',
        'description',
        'priority',
        'due_date_at',
        'area_uid',
        'goal_uid',
        'color',
        'status',
        'archived_at',
    ],
    goal: [
        'uid',
        'title',
        'why',
        'horizon',
        'strategy_horizon_years',
        'target_date',
        'area_uid',
        'color',
        'status',
        'archived_at',
    ],
    area: ['uid', 'name', 'description', 'color', 'archived_at'],
});
const SCOPE_MUTABLE_FIELDS = Object.freeze({
    project: [
        'name',
        'description',
        'priority',
        'due_date_at',
        'area_uid',
        'goal_uid',
        'color',
        'status',
    ],
    goal: [
        'title',
        'why',
        'horizon',
        'strategy_horizon_years',
        'target_date',
        'area_uid',
        'color',
        'status',
    ],
    area: ['name', 'description', 'color'],
});
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isPersistedUid = (value) =>
    typeof value === 'string' && value.length > 0 && value.length <= 255;
const isoOrNull = (value) =>
    value == null ? null : new Date(value).toISOString();
function linkedUid(source, publicField, association) {
    return Object.hasOwn(source, association)
        ? (source[association]?.uid ?? null)
        : (source[publicField] ?? null);
}
function scopeProjection(scopeType, row) {
    const source = row.get ? row.get({ plain: true }) : row;
    if (!SCOPE_FIELDS[scopeType])
        throw new PlannerError(422, 'INVALID_SCOPE_TYPE');
    const expanded = {
        ...source,
        area_uid: linkedUid(source, 'area_uid', 'Area'),
        goal_uid: linkedUid(source, 'goal_uid', 'Goal'),
        archived_at: isoOrNull(source.archived_at),
    };
    if (scopeType === 'project')
        expanded.due_date_at = isoOrNull(source.due_date_at);
    return Object.fromEntries(
        SCOPE_FIELDS[scopeType].map((field) => [
            field,
            expanded[field] === undefined ? null : expanded[field],
        ])
    );
}
function computeScopeEtag({ ownerUid, scopeType, row }) {
    if (typeof ownerUid !== 'string' || ownerUid.length === 0)
        throw new PlannerError(500, 'OWNER_UID_REQUIRED');
    return sha256Jcs({
        owner_uid: ownerUid,
        scope_type: scopeType,
        projection: scopeProjection(scopeType, row),
    });
}
function normalizeScopeOperation(operation) {
    const validUid =
        operation?.type === 'scope_create'
            ? UUID_V4.test(operation.uid || '')
            : isPersistedUid(operation?.uid);
    if (
        !operation ||
        Object.getPrototypeOf(operation) !== Object.prototype ||
        !['scope_create', 'scope_update'].includes(operation.type) ||
        !Object.hasOwn(SCOPE_MUTABLE_FIELDS, operation.scope_type) ||
        !validUid
    )
        throw new PlannerError(422, 'INVALID_SCOPE');
    const structural =
        operation.type === 'scope_create'
            ? ['type', 'scope_type', 'uid', 'expected_absent']
            : ['type', 'scope_type', 'uid', 'expected_etag'];
    const allowed = new Set([
        ...structural,
        ...SCOPE_MUTABLE_FIELDS[operation.scope_type],
    ]);
    const unknown = Object.keys(operation).find((key) => !allowed.has(key));
    if (unknown)
        throw new PlannerError(422, 'UNKNOWN_FIELD', { field: unknown });
    if (operation.type === 'scope_create' && operation.expected_absent !== true)
        throw new PlannerError(422, 'INVALID_SCOPE');
    if (
        operation.type === 'scope_update' &&
        !/^[0-9a-f]{64}$/.test(operation.expected_etag || '')
    )
        throw new PlannerError(422, 'INVALID_SCOPE_ETAG');
    if (
        operation.scope_type === 'goal' &&
        operation.strategy_horizon_years != null &&
        operation.horizon !== undefined &&
        operation.horizon !== 'year'
    )
        throw new PlannerError(422, 'INVALID_SCOPE');
    if (
        !Object.keys(operation).some((key) =>
            SCOPE_MUTABLE_FIELDS[operation.scope_type].includes(key)
        )
    )
        throw new PlannerError(422, 'INVALID_SCOPE');
    return Object.freeze(JSON.parse(canonicalize(operation)));
}
function assertGoalHorizonInvariant(row) {
    if (row.strategy_horizon_years != null && row.horizon !== 'year')
        throw new PlannerError(422, 'INVALID_SCOPE');
    return row;
}
function assertBottomUpBatch(operations) {
    if (
        !Array.isArray(operations) ||
        operations.length < 1 ||
        operations.length > 100
    ) {
        throw new PlannerError(422, 'INVALID_OPERATION_COUNT');
    }
    if (Buffer.byteLength(canonicalize(operations), 'utf8') > 262144) {
        throw new PlannerError(413, 'BATCH_TOO_LARGE');
    }
    const isArchive = (operation) =>
        operation.type === 'scope_lifecycle' && operation.action === 'archive';
    const firstArchive = operations.findIndex(isArchive);
    if (firstArchive === -1) return;
    if (
        operations
            .slice(firstArchive)
            .some((operation) => !isArchive(operation))
    ) {
        throw new PlannerError(422, 'INVALID_BATCH_ORDER');
    }
    const rank = Object.freeze({ project: 0, goal: 1, area: 2 });
    const actual = operations
        .slice(firstArchive)
        .map(({ scope_type, uid }) => ({ scope_type, uid }));
    const rawUidCompare = (left, right) =>
        left < right ? -1 : left > right ? 1 : 0;
    const sorted = [...actual].sort(
        (left, right) =>
            rank[left.scope_type] - rank[right.scope_type] ||
            rawUidCompare(left.uid, right.uid)
    );
    if (
        actual.some(
            (value, index) =>
                value.scope_type !== sorted[index].scope_type ||
                value.uid !== sorted[index].uid
        )
    ) {
        throw new PlannerError(422, 'INVALID_BATCH_ORDER');
    }
}
module.exports = {
    SCOPE_FIELDS,
    SCOPE_MUTABLE_FIELDS,
    linkedUid,
    scopeProjection,
    computeScopeEtag,
    normalizeScopeOperation,
    assertGoalHorizonInvariant,
    assertBottomUpBatch,
};
