const { Action } = require('../../../models');

async function findExternalReceipt({ actorUserId, requestId, transaction }) {
    return Action.findOne({
        where: {
            actor_user_id: actorUserId,
            resource_type: 'life_planner_external_receipt',
            resource_uid: requestId,
        },
        transaction,
    });
}

function assertExternalReplayOrConflict({ receipt, requestHash }) {
    if (receipt.metadata?.request_hash !== requestHash) {
        const error = new Error('IDEMPOTENCY_KEY_REUSED');
        error.status = 409;
        throw error;
    }
    if (receipt.metadata.state === 'reserved')
        return {
            status: 'ambiguous',
            attempted: 0,
            accepted: 0,
            failed: 0,
            status_codes: [],
        };
    if (receipt.metadata.response?.error) {
        const error = new Error(receipt.metadata.response.code);
        error.status = receipt.metadata.response.http_status;
        throw error;
    }
    return receipt.metadata.response;
}

async function createTerminalExternalReceipt({
    actorUserId,
    requestId,
    requestHash,
    response,
    effects,
    transactionNowMs,
    transaction,
}) {
    return Action.create(
        {
            actor_user_id: actorUserId,
            verb: 'life_planner_push_mutation',
            resource_type: 'life_planner_external_receipt',
            resource_uid: requestId,
            target_user_id: actorUserId,
            access_level: 'private',
            metadata: {
                request_hash: requestHash,
                state: 'terminal',
                response,
                effects,
            },
            created_at: transactionNowMs,
            updated_at: transactionNowMs,
        },
        { transaction, silent: true }
    );
}

async function reserveExternalAttempt({
    actorUserId,
    requestId,
    requestHash,
    transactionNowMs,
    transaction,
}) {
    const existing = await findExternalReceipt({
        actorUserId,
        requestId,
        transaction,
    });
    if (existing) {
        assertExternalReplayOrConflict({ receipt: existing, requestHash });
        if (existing.metadata.state === 'reserved')
            return {
                created: false,
                response: {
                    status: 'ambiguous',
                    attempted: 0,
                    accepted: 0,
                    failed: 0,
                    status_codes: [],
                },
            };
        return { created: false, response: existing.metadata.response };
    }
    await Action.create(
        {
            actor_user_id: actorUserId,
            verb: 'life_planner_push_test',
            resource_type: 'life_planner_external_receipt',
            resource_uid: requestId,
            target_user_id: actorUserId,
            access_level: 'private',
            metadata: {
                request_hash: requestHash,
                state: 'reserved',
                response: { status: 'reserved' },
            },
            created_at: transactionNowMs,
            updated_at: transactionNowMs,
        },
        { transaction, silent: true }
    );
    return { created: true };
}

async function finishExternalAttempt({
    actorUserId,
    requestId,
    response,
    transaction,
}) {
    const receipt = await Action.findOne({
        where: {
            actor_user_id: actorUserId,
            resource_type: 'life_planner_external_receipt',
            resource_uid: requestId,
        },
        transaction,
    });
    if (!receipt || receipt.metadata?.state !== 'reserved')
        throw new Error('PUSH_RECEIPT_FINALIZE_FAILED');
    const [count] = await Action.update(
        {
            metadata: {
                ...receipt.metadata,
                state: 'terminal',
                response,
            },
        },
        {
            where: { id: receipt.id, updated_at: receipt.updated_at },
            transaction,
        }
    );
    if (count !== 1) throw new Error('PUSH_RECEIPT_FINALIZE_LOST_CAS');
}

async function recoverExternalAttempts({
    beforeMs,
    transactionNowMs,
    transaction,
}) {
    const rows = await Action.findAll({
        where: { resource_type: 'life_planner_external_receipt' },
        transaction,
    });
    for (const receipt of rows) {
        if (
            receipt.metadata?.state === 'reserved' &&
            new Date(receipt.updated_at).getTime() < beforeMs
        ) {
            const [count] = await Action.update(
                {
                    metadata: {
                        ...receipt.metadata,
                        state: 'ambiguous',
                        response: {
                            status: 'ambiguous',
                            attempted: 0,
                            accepted: 0,
                            failed: 0,
                            status_codes: [],
                        },
                    },
                    updated_at: transactionNowMs,
                },
                {
                    where: { id: receipt.id, updated_at: receipt.updated_at },
                    transaction,
                }
            );
            if (count !== 1) continue;
        }
    }
}

module.exports = {
    findExternalReceipt,
    assertExternalReplayOrConflict,
    createTerminalExternalReceipt,
    reserveExternalAttempt,
    finishExternalAttempt,
    recoverExternalAttempts,
};
