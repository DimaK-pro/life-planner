'use strict';

const {
    getPlannerContext,
} = require('../../../../modules/planner/services/contextService');
const {
    previewBlockOperation,
    applyBlockEffect,
} = require('../../../../modules/planner/services/blockOperationService');
const {
    previewTaskOperation,
    applyTaskEffects,
} = require('../../../../modules/planner/services/taskOperationService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../../modules/planner/services/plannerService');

const invalidActors = [
    {},
    {
        kind: 'ui',
        userId: 1,
        ownerUid: 'owner',
        ownerTimeZone: 'Europe/Moscow',
    },
    {
        kind: 'ui',
        userId: 1,
        ownerUid: 'owner',
        ownerTimeZone: 'Europe/Moscow',
        apiTokenId: 2,
    },
    {
        kind: 'hermes',
        userId: 1,
        ownerUid: 'owner',
        ownerTimeZone: 'Europe/Moscow',
        apiTokenId: null,
    },
    {
        kind: 'hermes',
        userId: 1,
        ownerUid: 'owner',
        ownerTimeZone: 'Mars/Olympus',
        apiTokenId: 2,
    },
];
const poison = new Proxy(
    {},
    {
        get() {
            throw new Error('READ_TOUCHED_BEFORE_ACTOR');
        },
        ownKeys() {
            throw new Error('READ_TOUCHED_BEFORE_ACTOR');
        },
    }
);
const calls = [
    (actor) =>
        getPlannerContext({
            actor,
            from: poison,
            to: poison,
            query: poison,
            includeArchived: poison,
            transaction: poison,
        }),
    (actor) =>
        previewBlockOperation({
            actor,
            operation: poison,
            transaction: poison,
            transactionNowMs: poison,
            ownerTimeZone: poison,
        }),
    (actor) => applyBlockEffect({ actor, effect: poison, transaction: poison }),
    (actor) =>
        previewTaskOperation({
            actor,
            operation: poison,
            transaction: poison,
            transactionNowMs: poison,
        }),
    (actor) =>
        applyTaskEffects({ actor, effects: poison, transaction: poison }),
    (actor) => previewPlannerChanges({ actor, envelope: poison }),
    (actor) => applyPlannerChanges({ actor, envelope: poison }),
];

test.each(
    invalidActors.flatMap((actor, actorIndex) =>
        calls.map((call, callIndex) => [actorIndex, callIndex, actor, call])
    )
)(
    'actor shape %i is rejected first at service %i',
    async (_actorIndex, _callIndex, actor, call) => {
        await expect(
            Promise.resolve().then(() => call(actor))
        ).rejects.toMatchObject({ code: 'INVALID_ACTOR' });
    }
);
