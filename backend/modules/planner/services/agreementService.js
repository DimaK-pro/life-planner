'use strict';

const { Note, User } = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { computeAgreementEtag } = require('../domain/etag');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
} = require('../domain/settings');

function agreementProjection(note) {
    return {
        uid: note.uid,
        title: note.title,
        content: note.content,
        pin_to_sidebar: Boolean(note.pin_to_sidebar),
        etag: computeAgreementEtag(note),
    };
}
function agreementEffectProjection(note, content = note.content) {
    return {
        uid: note.uid,
        title: note.title,
        content,
        pin_to_sidebar: Boolean(note.pin_to_sidebar),
    };
}
async function previewAgreementOperation({
    actor,
    operation,
    transaction,
    settingsPreimage = null,
}) {
    const user =
        settingsPreimage === null
            ? await User.findByPk(actor.userId, { transaction })
            : null;
    if (settingsPreimage === null && !user)
        throw new PlannerError(404, 'OWNER_NOT_FOUND');
    const settings =
        settingsPreimage === null
            ? normalizeSettingsAggregate(user)
            : settingsPreimage.lifePlanner;
    const settingsTimezone =
        settingsPreimage === null ? user.timezone : settingsPreimage.timezone;
    if (operation.type === 'agreement_ensure') {
        if (operation.expected_pointer_absent !== true)
            throw new PlannerError(
                422,
                'INVALID_AGREEMENT_POINTER_PRECONDITION'
            );
        if (settings.agreements_note_uid) {
            if (settings.agreements_note_uid !== operation.note_uid)
                throw new PlannerError(422, 'INVALID_AGREEMENT_POINTER');
            const existing = await Note.findOne({
                where: { uid: operation.note_uid, user_id: actor.userId },
                transaction,
            });
            if (!existing)
                throw new PlannerError(422, 'INVALID_AGREEMENT_POINTER');
            return {
                type: 'agreement_ensure',
                target_type: 'agreement',
                uid: existing.uid,
                expected_absent: false,
                before: agreementProjection(existing),
                after: agreementProjection(existing),
            };
        }
        const currentSettingsEtag = computeSettingsEtag({
            ownerUid: actor.ownerUid,
            timezone: settingsTimezone,
            lifePlanner: settings,
        });
        if (operation.expected_settings_etag !== currentSettingsEtag)
            throw new PlannerError(412, 'STALE_VERSION');
        return {
            type: 'agreement_ensure',
            target_type: 'agreement',
            uid: operation.note_uid,
            expected_absent: true,
            before: null,
            after: {
                uid: operation.note_uid,
                title: 'Life Planner agreements',
                content: operation.initial_content,
                pin_to_sidebar: true,
            },
            expected_settings_etag: currentSettingsEtag,
        };
    }
    const note = await Note.findOne({
        where: { uid: operation.note_uid, user_id: actor.userId },
        transaction,
    });
    if (
        !settings.agreements_note_uid ||
        settings.agreements_note_uid !== operation.note_uid ||
        !note ||
        computeAgreementEtag(note) !== operation.expected_note_etag
    )
        throw new PlannerError(412, 'STALE_VERSION');
    return {
        type: 'agreement_update',
        target_type: 'agreement',
        uid: note.uid,
        expected_etag: operation.expected_note_etag,
        before: agreementProjection(note),
        after: agreementEffectProjection(note, operation.content),
    };
}
async function applyAgreementEffect({
    actor,
    effect,
    transaction,
    transactionNowMs,
}) {
    if (!Number.isSafeInteger(transactionNowMs))
        throw new PlannerError(500, 'TRANSACTION_CLOCK_REQUIRED');
    const user = await User.findByPk(actor.userId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    if (!user) throw new PlannerError(404, 'OWNER_NOT_FOUND');
    if (effect.type === 'agreement_ensure') {
        const settings = normalizeSettingsAggregate(user);
        if (effect.expected_absent === false) {
            if (settings.agreements_note_uid !== effect.uid)
                throw new PlannerError(412, 'STALE_VERSION');
            const existing = await Note.findOne({
                where: { uid: effect.uid, user_id: actor.userId },
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (
                !existing ||
                computeAgreementEtag(existing) !== effect.before.etag
            )
                throw new PlannerError(412, 'STALE_VERSION');
            return { ...effect, after: agreementProjection(existing) };
        }
        if (
            settings.agreements_note_uid !== null &&
            settings.agreements_note_uid !== effect.uid
        )
            throw new PlannerError(412, 'STALE_VERSION');
        const collision = await Note.findOne({
            where: { uid: effect.uid },
            transaction,
            lock: transaction.LOCK.UPDATE,
        });
        if (collision) throw new PlannerError(412, 'STALE_VERSION');
        const note = await Note.create(
            {
                uid: effect.uid,
                user_id: actor.userId,
                title: effect.after.title,
                content: effect.after.content,
                pin_to_sidebar: true,
            },
            { transaction }
        );
        await note.reload({ transaction });
        return { ...effect, after: agreementProjection(note) };
    }
    const note = await Note.findOne({
        where: { uid: effect.uid, user_id: actor.userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    if (
        !note ||
        normalizeSettingsAggregate(user).agreements_note_uid !== effect.uid ||
        computeAgreementEtag(note) !== effect.expected_etag
    )
        throw new PlannerError(412, 'STALE_VERSION');
    const lockedUpdatedAt = note.updated_at;
    const [changed] = await Note.update(
        { content: effect.after.content },
        {
            where: {
                id: note.id,
                user_id: actor.userId,
                updated_at: lockedUpdatedAt,
            },
            transaction,
        }
    );
    if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
    const reloaded = await Note.findOne({
        where: { id: note.id, user_id: actor.userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    return { ...effect, after: agreementProjection(reloaded) };
}
module.exports = { previewAgreementOperation, applyAgreementEffect };
