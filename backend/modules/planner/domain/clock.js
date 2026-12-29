const { Transaction } = require('sequelize');

function validatePlannerTestClock(env = process.env) {
    const fixed = env.LIFE_PLANNER_TEST_NOW;
    if (fixed === undefined) return null;
    if (env.NODE_ENV !== 'test')
        throw new Error('LIFE_PLANNER_TEST_NOW_FORBIDDEN');
    // SQLite's date parser supports four-digit years. Reject unsupported pins
    // before they can yield NULL (and CAST(NULL) cannot become a valid clock).
    const fixedMs = typeof fixed === 'string' ? Date.parse(fixed) : NaN;
    if (
        typeof fixed !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(fixed) ||
        !Number.isSafeInteger(fixedMs) ||
        fixedMs <= 0 ||
        fixedMs > 8640000000000000 ||
        new Date(fixedMs).toISOString() !== fixed
    )
        throw new Error('LIFE_PLANNER_TEST_NOW_INVALID');
    return fixed;
}

async function readTransactionNowMs(transaction) {
    const fixed = validatePlannerTestClock();
    const [rows] = await transaction.sequelize.query(
        fixed === null
            ? "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS transaction_now_ms"
            : "SELECT CAST(unixepoch(:test_now, 'subsec') * 1000 AS INTEGER) AS transaction_now_ms",
        {
            transaction,
            ...(fixed === null ? {} : { replacements: { test_now: fixed } }),
        }
    );

    const transactionNowMs = rows?.[0]?.transaction_now_ms;

    if (
        !Number.isSafeInteger(transactionNowMs) ||
        transactionNowMs <= 0 ||
        transactionNowMs > 8640000000000000
    ) {
        throw new TypeError('INVALID_TRANSACTION_CLOCK');
    }

    return transactionNowMs;
}

async function withImmediateTransaction(sequelize, work) {
    return sequelize.transaction(
        { type: Transaction.TYPES.IMMEDIATE },
        async (transaction) =>
            work({
                transaction,
                transactionNowMs: await readTransactionNowMs(transaction),
            })
    );
}

module.exports = {
    readTransactionNowMs,
    withImmediateTransaction,
    validatePlannerTestClock,
};
