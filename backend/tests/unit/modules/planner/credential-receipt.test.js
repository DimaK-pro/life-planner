const {
    sha256Jcs,
} = require('../../../../modules/planner/domain/canonical-json');
const {
    buildApplyReceiptSeal,
} = require('../../../../modules/planner/domain/apply-receipt-seal');
const {
    readReceiptMetadata,
} = require('../../../../modules/planner/repositories/actionReceiptRepository');
const {
    credentialReceiptProjection,
    assertCredentialReceiptTerminal,
} = require('../../../../modules/planner/services/mcpTokenService');

const token = Object.freeze({
    id: 17,
    name: 'Hermes',
    token_prefix: 'tt_012345678',
    created_at: new Date('2026-09-01T08:00:00.000Z'),
    expires_at: null,
    revoked_at: null,
});
const seal = buildApplyReceiptSeal({
    contract_version: 1,
    request_id: '00000000-0000-4000-8000-000000000942',
    actor_kind: 'ui',
    principal_record_id: '00000000-0000-4000-8000-000000000941',
    context_from: null,
    context_to: null,
    context_etag: null,
    preview_hash: sha256Jcs({
        contract_version: 1,
        operation: {
            type: 'credential_issue',
            expected_set_etag: 'a'.repeat(64),
            credential_name: 'Hermes',
            expires_at: null,
        },
    }),
    impact_hash: null,
    normalized_operations: [
        {
            type: 'credential_issue',
            expected_set_etag: 'a'.repeat(64),
            credential_name: 'Hermes',
            expires_at: null,
        },
    ],
    preconditions: [
        {
            kind: 'credential_set',
            owner_uid: '00000000-0000-4000-8000-000000000941',
            expected_set_etag: 'a'.repeat(64),
        },
    ],
    protected_choices: {},
});

function receipt(response, effects) {
    return {
        metadata: {
            receipt_version: 1,
            request_hash: sha256Jcs(seal),
            receipt_seal: seal,
            terminal_response: response,
            terminal_effects: effects,
        },
    };
}

test('accepts the one redacted Foundation-compatible credential terminal schema', () => {
    const credential = credentialReceiptProjection(token);
    const response = { credential };
    const effects = [
        {
            type: 'credential_issued',
            target_type: 'credential',
            uid: '17',
            before: null,
            after: credential,
        },
    ];
    expect(() =>
        assertCredentialReceiptTerminal({ response, effects })
    ).not.toThrow();
    expect(readReceiptMetadata(receipt(response, effects))).toMatchObject({
        terminal_response: response,
        terminal_effects: effects,
    });
    expect(JSON.stringify(receipt(response, effects))).not.toMatch(
        /token_hash|rawToken|raw_token|secret/i
    );
});

test.each([
    [{ token: 'tt_forbidden' }, []],
    [
        {
            credential: credentialReceiptProjection(token),
            token_prefix: 'tt_forbidden',
        },
        [],
    ],
    [
        {
            credential: {
                credential_prefix: 'tt_safe',
                client_secret: 'forbidden',
            },
        },
        [],
    ],
    [
        { credential: credentialReceiptProjection(token) },
        [{ type: 'credential_issued', after: { raw_token: 'forbidden' } }],
    ],
])(
    'rejects raw/token/secret-bearing receipt metadata %#',
    (response, effects) => {
        expect(() =>
            assertCredentialReceiptTerminal({ response, effects })
        ).toThrow(
            expect.objectContaining({ code: 'INVALID_CREDENTIAL_RECEIPT' })
        );
        let error;
        try {
            readReceiptMetadata(receipt(response, effects));
        } catch (caught) {
            error = caught;
        }
        expect(error).toMatchObject({ code: 'RECEIPT_SECRET_KEY' });
    }
);

const rawCredential = `tt_${'f'.repeat(64)}`;

test.each([
    rawCredential,
    `backup ${rawCredential}`,
    `${rawCredential} backup`,
])(
    'closed terminal validation rejects a raw credential fragment hidden in a safe field %#',
    (name) => {
        const credential = { ...credentialReceiptProjection(token), name };
        const response = { credential };
        const effects = [
            {
                type: 'credential_issued',
                target_type: 'credential',
                uid: '17',
                before: null,
                after: credential,
            },
        ];
        expect(() =>
            assertCredentialReceiptTerminal({ response, effects })
        ).toThrow(
            expect.objectContaining({ code: 'INVALID_CREDENTIAL_RECEIPT' })
        );
        const persisted = readReceiptMetadata(receipt(response, effects));
        expect(() =>
            assertCredentialReceiptTerminal({
                response: persisted.terminal_response,
                effects: persisted.terminal_effects,
            })
        ).toThrow(
            expect.objectContaining({ code: 'INVALID_CREDENTIAL_RECEIPT' })
        );
    }
);
