const {
    APPLY_TRANSACTION_TIME_V1,
} = require('../../../../modules/planner/domain/effect-timestamps');
const {
    CANCELLED_BLOCK_AFTER_V1,
    buildCancelledBlockAfter,
} = require('../../../../modules/planner/domain/block-cancellation');

const expected = Object.freeze({
    state: 'cancelled',
    outcome: null,
    cancelled_at: APPLY_TRANSACTION_TIME_V1,
    reminder_for_start_at: null,
    reminder_due_at: null,
    reminder_status: 'not_eligible',
    reminder_attempt_id: null,
    reminder_attempting_at: null,
    reminder_attempted_at: null,
    reminder_failure_reason: null,
});

describe('cancelled schedule block shape', () => {
    test.each([
        'not_eligible',
        'muted',
        'pending',
        'attempting',
        'sent',
        'failed',
    ])('cancellation clears a %s reminder atomically', (reminder_status) => {
        const result = buildCancelledBlockAfter({
            reminder_status,
            reminder_attempt_id: 'attempt',
            outcome: 'done',
        });

        expect(result).toEqual(expected);
        expect(result).toBe(CANCELLED_BLOCK_AFTER_V1);
        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.isFrozen(result.cancelled_at)).toBe(true);
    });

    test('does not inspect the previous persisted reminder shape', () => {
        let trapCount = 0;
        const previous = new Proxy(
            {},
            {
                get() {
                    trapCount += 1;
                    throw new Error('PREVIOUS_BLOCK_OBSERVED');
                },
                ownKeys() {
                    trapCount += 1;
                    throw new Error('PREVIOUS_BLOCK_OBSERVED');
                },
            }
        );

        expect(buildCancelledBlockAfter(previous)).toBe(
            CANCELLED_BLOCK_AFTER_V1
        );
        expect(trapCount).toBe(0);
    });

    test('ignores even a revoked previous-block Proxy', () => {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();

        expect(buildCancelledBlockAfter(proxy)).toBe(CANCELLED_BLOCK_AFTER_V1);
    });
});
