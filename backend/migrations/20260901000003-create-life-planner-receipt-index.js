'use strict';

const { QueryTypes } = require('sequelize');

const INDEX_NAME = 'life_planner_receipt_actor_resource_uid_unique';
const INDEX_COLUMNS = Object.freeze([
    'actor_user_id',
    'resource_type',
    'resource_uid',
]);
const INDEX_KEY_SHAPE = Object.freeze(
    INDEX_COLUMNS.map((name) =>
        Object.freeze({ name, coll: 'BINARY', desc: 0 })
    )
);
const INDEX_PREDICATE = "resource_type = 'life_planner_receipt'";
const CREATE_INDEX_SQL = `
CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique
ON actions(actor_user_id,resource_type,resource_uid)
WHERE resource_type = 'life_planner_receipt'
`;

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

    return { end: sql.length - 1, value: raw };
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

function extractPredicate(sql) {
    const match = String(sql ?? '').match(/\bWHERE\s+([\s\S]+)$/i);
    return match ? normalizeSql(match[1]) : null;
}

function mismatchError() {
    const error = new Error('MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX');
    error.code = 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX';
    return error;
}

async function inspectReceiptIndex(queryInterface, transaction) {
    const { sequelize } = queryInterface;
    const indexes = await sequelize.query("PRAGMA index_list('actions')", {
        type: QueryTypes.SELECT,
        transaction,
    });
    const catalogEntry = indexes.find(
        ({ name }) => String(name).toLowerCase() === INDEX_NAME.toLowerCase()
    );
    const [definition] = await sequelize.query(
        "SELECT name,tbl_name,sql FROM sqlite_master WHERE type='index' AND lower(name)=lower(:name)",
        {
            replacements: { name: INDEX_NAME },
            type: QueryTypes.SELECT,
            transaction,
        }
    );

    if (!catalogEntry && !definition) return null;

    const actualName = definition?.name ?? catalogEntry?.name ?? INDEX_NAME;
    const columns = await sequelize.query(
        `PRAGMA index_info('${actualName}')`,
        {
            type: QueryTypes.SELECT,
            transaction,
        }
    );
    const extendedColumns = await sequelize.query(
        `PRAGMA index_xinfo('${actualName}')`,
        {
            type: QueryTypes.SELECT,
            transaction,
        }
    );
    return {
        name: actualName,
        table: definition?.tbl_name ?? null,
        unique: Number(catalogEntry?.unique ?? 0),
        partial: Number(catalogEntry?.partial ?? 0),
        columns: columns
            .sort((left, right) => Number(left.seqno) - Number(right.seqno))
            .map(({ name }) => name),
        keyShape: extendedColumns
            .filter(({ key }) => Number(key) === 1)
            .sort((left, right) => Number(left.seqno) - Number(right.seqno))
            .map(({ name, coll, desc }) => ({
                name,
                coll,
                desc: Number(desc),
            })),
        predicate: extractPredicate(definition?.sql),
    };
}

async function assertExactReceiptIndex(queryInterface, transaction) {
    const actual = await inspectReceiptIndex(queryInterface, transaction);
    if (
        actual?.name !== INDEX_NAME ||
        actual?.table !== 'actions' ||
        actual.unique !== 1 ||
        actual.partial !== 1 ||
        JSON.stringify(actual.columns) !== JSON.stringify(INDEX_COLUMNS) ||
        JSON.stringify(actual.keyShape) !== JSON.stringify(INDEX_KEY_SHAPE) ||
        actual.predicate !== INDEX_PREDICATE
    ) {
        throw mismatchError();
    }
}

module.exports = {
    assertExactReceiptIndex,

    async up(queryInterface) {
        const { sequelize } = queryInterface;
        await sequelize.transaction(async (transaction) => {
            const existing = await inspectReceiptIndex(
                queryInterface,
                transaction
            );
            if (existing) {
                await assertExactReceiptIndex(queryInterface, transaction);
                return;
            }

            await sequelize.query(CREATE_INDEX_SQL, { transaction });
            await assertExactReceiptIndex(queryInterface, transaction);
        });
    },

    async down(queryInterface) {
        const { sequelize } = queryInterface;
        await sequelize.transaction(async (transaction) => {
            const existing = await inspectReceiptIndex(
                queryInterface,
                transaction
            );
            if (!existing) return;

            await assertExactReceiptIndex(queryInterface, transaction);
            await sequelize.query(`DROP INDEX ${INDEX_NAME}`, { transaction });
        });
    },
};
