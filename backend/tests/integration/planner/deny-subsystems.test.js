'use strict';

const {
    EARLY_LEGACY_DENIALS,
} = require('../../../modules/planner/legacyWriteGate');
const {
    defineLegacyIngressSuite,
} = require('../../helpers/legacyIngressHarness');

const capabilities = new Set([
    'backup.json',
    'caldav.use',
    'template.create',
    'template.save_project',
    'template.clone',
    'template.update',
    'template.delete',
    'template.marketplace_install',
    'habit.create',
    'habit.update',
    'habit.delete',
    'habit.completion.create',
    'habit.completion.delete',
]);
const rows = EARLY_LEGACY_DENIALS.filter((row) =>
    capabilities.has(row.capability)
);

defineLegacyIngressSuite({
    name: 'subsystem-ingress',
    rows,
    expectedCount: 60,
});
