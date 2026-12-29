const {
    SCHEDULING_BLOCK_OPERATIONS,
    FACTUAL_BLOCK_OPERATIONS,
    assertBlockMutationAllowed,
} = require('../../../../modules/planner/domain/locks');
const {
    decideBlockReminder,
} = require('../../../../modules/planner/domain/reminders');

const actors = ['ui', 'hermes'];
const policies = ['flexible', 'protected', 'locked'];
const MAX_DATE_MS = 8640000000000000;
const invalidEpochValues = [
    undefined,
    null,
    '1000',
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    MAX_DATE_MS + 1,
    -MAX_DATE_MS - 1,
    Number.MAX_SAFE_INTEGER + 1,
];
const schedulingCases = actors.flatMap((actorKind) =>
    policies.flatMap((lockPolicy) =>
        SCHEDULING_BLOCK_OPERATIONS.map((operation) => ({
            actorKind,
            lockPolicy,
            operation,
        }))
    )
);

function captureError(call) {
    try {
        call();
        return null;
    } catch (error) {
        return error;
    }
}

function decisionResult(call) {
    const error = captureError(call);
    return {
        allowed: error === null,
        code: error?.code ?? null,
    };
}

describe('planner block lock decisions', () => {
    test.each(schedulingCases)(
        '$actorKind $operation on $lockPolicy follows the scheduling lock matrix',
        ({ actorKind, lockPolicy, operation }) => {
            const call = () =>
                assertBlockMutationAllowed({
                    actorKind,
                    lockPolicy,
                    operation,
                });

            expect(decisionResult(call)).toEqual({
                allowed: lockPolicy !== 'locked',
                code: lockPolicy === 'locked' ? 'LOCKED_BY_POLICY' : null,
            });
        }
    );

    test.each(
        actors.flatMap((actorKind) =>
            policies.map((lockPolicy) => ({ actorKind, lockPolicy }))
        )
    )(
        '$actorKind may change factual notification and an at-start locked outcome for $lockPolicy',
        ({ actorKind, lockPolicy }) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind,
                    lockPolicy,
                    operation: 'block_notification',
                })
            ).not.toThrow();
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind,
                    lockPolicy,
                    operation: 'block_outcome',
                    startAtMs: 1000,
                    transactionNowMs: 1000,
                })
            ).not.toThrow();
        }
    );

    test.each(
        actors.flatMap((actorKind) =>
            policies.flatMap((lockPolicy) => [
                {
                    actorKind,
                    lockPolicy,
                    label: 'before',
                    transactionNowMs: 999,
                    allowed: false,
                },
                {
                    actorKind,
                    lockPolicy,
                    label: 'equality',
                    transactionNowMs: 1000,
                    allowed: true,
                },
                {
                    actorKind,
                    lockPolicy,
                    label: 'after',
                    transactionNowMs: 1001,
                    allowed: true,
                },
            ])
        )
    )(
        '$actorKind outcome $label start on $lockPolicy has exact boundary',
        ({ actorKind, lockPolicy, transactionNowMs, allowed }) => {
            const call = () =>
                assertBlockMutationAllowed({
                    actorKind,
                    lockPolicy,
                    operation: 'block_outcome',
                    startAtMs: 1000,
                    transactionNowMs,
                });

            expect(decisionResult(call)).toEqual({
                allowed,
                code: allowed ? null : 'OUTCOME_BEFORE_START',
            });
        }
    );

    test.each(policies)(
        'Hermes cannot express a %s lock change',
        (lockPolicy) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind: 'hermes',
                    lockPolicy,
                    operation: 'block_lock_change',
                    nextLockPolicy: 'flexible',
                })
            ).toThrow('LOCKED_BY_POLICY');
        }
    );

    test.each([
        ['flexible', 'flexible', false, true],
        ['flexible', 'protected', false, true],
        ['flexible', 'locked', false, true],
        ['protected', 'flexible', false, true],
        ['protected', 'protected', false, true],
        ['protected', 'locked', false, true],
        ['locked', 'flexible', false, false],
        ['locked', 'protected', false, false],
        ['locked', 'locked', false, true],
        ['locked', 'flexible', true, true],
        ['locked', 'protected', true, true],
    ])(
        'UI lock transition %s -> %s confirmed=%s allowed=%s',
        (lockPolicy, nextLockPolicy, manualUnlockConfirmed, allowed) => {
            const call = () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy,
                    operation: 'block_lock_change',
                    nextLockPolicy,
                    manualUnlockConfirmed,
                });

            expect(decisionResult(call)).toEqual({
                allowed,
                code: allowed ? null : 'MANUAL_UNLOCK_CONFIRMATION_REQUIRED',
            });
        }
    );

    test('locked UI unlock is standalone and confirmed; same-policy is a no-op', () => {
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'locked',
                operation: 'block_lock_change',
                nextLockPolicy: 'protected',
            })
        ).toThrow('MANUAL_UNLOCK_CONFIRMATION_REQUIRED');
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'locked',
                operation: 'block_lock_change',
                nextLockPolicy: 'protected',
                manualUnlockConfirmed: true,
            })
        ).not.toThrow();
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'locked',
                operation: 'block_lock_change',
                nextLockPolicy: 'locked',
            })
        ).not.toThrow();
    });

    test.each([
        ['ui', 'flexible', true],
        ['ui', 'protected', true],
        ['ui', 'locked', true],
        ['hermes', 'flexible', true],
        ['hermes', 'protected', true],
        ['hermes', 'locked', false],
    ])(
        '%s create with %s policy allowed=%s',
        (actorKind, lockPolicy, allowed) => {
            const call = () =>
                assertBlockMutationAllowed({
                    actorKind,
                    lockPolicy,
                    operation: 'block_create',
                });

            expect(decisionResult(call)).toEqual({
                allowed,
                code: allowed ? null : 'LOCKED_BY_POLICY',
            });
        }
    );

    test('exports closed operation tables', () => {
        expect(SCHEDULING_BLOCK_OPERATIONS).toEqual([
            'block_move',
            'block_resize',
            'block_cancel',
            'block_restore',
        ]);
        expect(FACTUAL_BLOCK_OPERATIONS).toEqual([
            'block_outcome',
            'block_notification',
        ]);
        expect(Object.isFrozen(SCHEDULING_BLOCK_OPERATIONS)).toBe(true);
        expect(Object.isFrozen(FACTUAL_BLOCK_OPERATIONS)).toBe(true);
    });

    test('reports policy denials as the canonical HTTP 403 error', () => {
        const error = captureError(() =>
            assertBlockMutationAllowed({
                actorKind: 'hermes',
                lockPolicy: 'locked',
                operation: 'block_create',
            })
        );

        expect(error).toMatchObject({
            name: 'PlannerError',
            code: 'LOCKED_BY_POLICY',
            status: 403,
        });
    });

    test.each([
        ['bad actor', { actorKind: 'admin', lockPolicy: 'flexible' }],
        ['bad policy', { actorKind: 'ui', lockPolicy: 'open' }],
    ])('rejects %s before applying a decision', (_label, values) => {
        expect(() =>
            assertBlockMutationAllowed({
                ...values,
                operation: 'block_move',
            })
        ).toThrow('INVALID_LOCK_DECISION');
    });

    test('rejects unknown operations and next policies', () => {
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'flexible',
                operation: 'block_delete',
            })
        ).toThrow('UNKNOWN_BLOCK_OPERATION');
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'flexible',
                operation: 'block_lock_change',
                nextLockPolicy: 'open',
            })
        ).toThrow('INVALID_LOCK_POLICY');
    });

    test.each([
        [
            'INVALID_LOCK_DECISION',
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'admin',
                    lockPolicy: 'flexible',
                    operation: 'block_move',
                }),
        ],
        [
            'INVALID_LOCK_POLICY',
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_lock_change',
                    nextLockPolicy: 'open',
                }),
        ],
        [
            'UNKNOWN_BLOCK_OPERATION',
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_delete',
                }),
        ],
        [
            'INVALID_OUTCOME_CLOCK',
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_outcome',
                    startAtMs: 1000,
                    transactionNowMs: Number.NaN,
                }),
        ],
    ])('%s uses the canonical HTTP 422 status', (code, call) => {
        const error = captureError(call);

        expect(error).toMatchObject({
            name: 'PlannerError',
            code,
            status: 422,
        });
    });

    test.each([false, 1, 'true', null])(
        'only literal true confirms a locked UI transition: %p',
        (manualUnlockConfirmed) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'locked',
                    operation: 'block_lock_change',
                    nextLockPolicy: 'flexible',
                    manualUnlockConfirmed,
                })
            ).toThrow('MANUAL_UNLOCK_CONFIRMATION_REQUIRED');
        }
    );

    test('manual confirmation cannot bypass a locked scheduling mutation', () => {
        expect(() =>
            assertBlockMutationAllowed({
                actorKind: 'ui',
                lockPolicy: 'locked',
                operation: 'block_move',
                manualUnlockConfirmed: true,
            })
        ).toThrow('LOCKED_BY_POLICY');
    });

    test.each(invalidEpochValues)(
        'rejects invalid outcome start clock %p',
        (startAtMs) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_outcome',
                    startAtMs,
                    transactionNowMs: 1000,
                })
            ).toThrow('INVALID_OUTCOME_CLOCK');
        }
    );

    test.each([-MAX_DATE_MS, MAX_DATE_MS])(
        'accepts the inclusive Date boundary for outcomes: %i',
        (timestamp) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_outcome',
                    startAtMs: timestamp,
                    transactionNowMs: timestamp,
                })
            ).not.toThrow();
        }
    );

    test.each(invalidEpochValues)(
        'rejects invalid outcome transaction clock %p',
        (transactionNowMs) => {
            expect(() =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_outcome',
                    startAtMs: 1000,
                    transactionNowMs,
                })
            ).toThrow('INVALID_OUTCOME_CLOCK');
        }
    );

    test('keeps conflict errors at HTTP 409', () => {
        const errors = [
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'flexible',
                    operation: 'block_outcome',
                    startAtMs: 1001,
                    transactionNowMs: 1000,
                }),
            () =>
                assertBlockMutationAllowed({
                    actorKind: 'ui',
                    lockPolicy: 'locked',
                    operation: 'block_lock_change',
                    nextLockPolicy: 'protected',
                }),
        ].map(captureError);

        expect(
            errors.map(({ name, code, status }) => ({ name, code, status }))
        ).toEqual([
            {
                name: 'PlannerError',
                code: 'OUTCOME_BEFORE_START',
                status: 409,
            },
            {
                name: 'PlannerError',
                code: 'MANUAL_UNLOCK_CONFIRMATION_REQUIRED',
                status: 409,
            },
        ]);
    });
});

describe('planner reminder decisions', () => {
    test.each([
        [
            600000,
            'default',
            {
                reminderStatus: 'pending',
                reminderForStartAtMs: 2000000,
                reminderDueAtMs: 1400000,
            },
        ],
        [
            599999,
            'default',
            {
                reminderStatus: 'not_eligible',
                reminderForStartAtMs: 2000000,
                reminderDueAtMs: null,
            },
        ],
        [
            600000,
            'muted',
            {
                reminderStatus: 'muted',
                reminderForStartAtMs: 2000000,
                reminderDueAtMs: null,
            },
        ],
    ])(
        'decides reminder at offset %i mode %s',
        (offset, notificationMode, expected) => {
            expect(
                decideBlockReminder({
                    startAtMs: 2000000,
                    transactionNowMs: 2000000 - offset,
                    notificationMode,
                })
            ).toEqual(expected);
        }
    );

    test.each([0, -1, -600000])(
        'does not create a late reminder at offset %i',
        (offset) => {
            expect(
                decideBlockReminder({
                    startAtMs: 2000000,
                    transactionNowMs: 2000000 - offset,
                    notificationMode: 'default',
                })
            ).toEqual({
                reminderStatus: 'not_eligible',
                reminderForStartAtMs: 2000000,
                reminderDueAtMs: null,
            });
        }
    );

    test('muted mode stays muted regardless of lead time', () => {
        expect(
            decideBlockReminder({
                startAtMs: 1000,
                transactionNowMs: 2000,
                notificationMode: 'muted',
            })
        ).toEqual({
            reminderStatus: 'muted',
            reminderForStartAtMs: 1000,
            reminderDueAtMs: null,
        });
    });

    test.each(invalidEpochValues)(
        'rejects invalid reminder start clock %p',
        (startAtMs) => {
            expect(() =>
                decideBlockReminder({
                    startAtMs,
                    transactionNowMs: 1000,
                    notificationMode: 'default',
                })
            ).toThrow('INVALID_REMINDER_CLOCK');
        }
    );

    test.each(invalidEpochValues)(
        'rejects invalid reminder transaction clock %p',
        (transactionNowMs) => {
            expect(() =>
                decideBlockReminder({
                    startAtMs: 1000,
                    transactionNowMs,
                    notificationMode: 'default',
                })
            ).toThrow('INVALID_REMINDER_CLOCK');
        }
    );

    test.each([undefined, null, 'silent', 'DEFAULT', 0])(
        'rejects invalid notification mode %p',
        (notificationMode) => {
            expect(() =>
                decideBlockReminder({
                    startAtMs: 2000000,
                    transactionNowMs: 1000000,
                    notificationMode,
                })
            ).toThrow('INVALID_NOTIFICATION_MODE');
        }
    );

    test.each([
        [MAX_DATE_MS, MAX_DATE_MS - 600000, MAX_DATE_MS - 600000],
        [-MAX_DATE_MS + 600000, -MAX_DATE_MS, -MAX_DATE_MS],
    ])(
        'accepts inclusive Date boundaries without overflowing the due time',
        (startAtMs, transactionNowMs, reminderDueAtMs) => {
            expect(
                decideBlockReminder({
                    startAtMs,
                    transactionNowMs,
                    notificationMode: 'default',
                })
            ).toEqual({
                reminderStatus: 'pending',
                reminderForStartAtMs: startAtMs,
                reminderDueAtMs,
            });
        }
    );
});
