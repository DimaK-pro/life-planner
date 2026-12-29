'use strict';
const fs = require('node:fs'),
    path = require('node:path');
const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, S_IFMT, S_IFREG, S_IFDIR } =
    fs.constants;
const UUID4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function numeric(value, name) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 3)
        throw new Error(`WRITER_LEASE_${name}_FD`);
    return parsed;
}
function same(stat, dev, ino, kind) {
    if (stat.dev !== dev || stat.ino !== ino || (stat.mode & S_IFMT) !== kind)
        throw new Error('WRITER_LEASE_IDENTITY_MISMATCH');
}
function adoptInheritedWriterLease({
    dbPath,
    environment = process.env,
    fsApi = fs,
}) {
    if (!path.isAbsolute(dbPath))
        throw new Error('WRITER_LEASE_ABSOLUTE_DB_REQUIRED');
    const leaseFd = numeric(environment.LIFE_PLANNER_WRITER_LEASE_FD, 'LEASE'),
        parentFd = numeric(environment.LIFE_PLANNER_DB_PARENT_FD, 'PARENT');
    let evidence;
    try {
        evidence = JSON.parse(
            environment.LIFE_PLANNER_WRITER_LEASE_EVIDENCE || ''
        );
    } catch {
        throw new Error('WRITER_LEASE_INVALID_EVIDENCE');
    }
    const required = [
        'lease_id',
        'boot_id',
        'lease_dev',
        'lease_ino',
        'db_parent_dev',
        'db_parent_ino',
        'db_name',
        'db_existed',
        'db_dev',
        'db_ino',
    ];
    if (
        Object.keys(evidence).sort().join(',') !== required.sort().join(',') ||
        !UUID4.test(evidence.lease_id) ||
        path.basename(dbPath) !== evidence.db_name
    )
        throw new Error('WRITER_LEASE_INVALID_EVIDENCE');
    let stopped = false,
        expectedDb = evidence.db_existed
            ? [evidence.db_dev, evidence.db_ino]
            : null;
    const validate = () => {
        if (stopped) throw new Error('WRITER_LEASE_RELEASED');
        same(
            fsApi.fstatSync(leaseFd),
            evidence.lease_dev,
            evidence.lease_ino,
            S_IFREG
        );
        same(
            fsApi.fstatSync(parentFd),
            evidence.db_parent_dev,
            evidence.db_parent_ino,
            S_IFDIR
        );
        const openedParent = fsApi.openSync(
            path.dirname(dbPath),
            O_RDONLY | O_DIRECTORY | O_NOFOLLOW
        );
        try {
            same(
                fsApi.fstatSync(openedParent),
                evidence.db_parent_dev,
                evidence.db_parent_ino,
                S_IFDIR
            );
        } finally {
            fsApi.closeSync(openedParent);
        }
        const data = Buffer.alloc(129),
            count = fsApi.readSync(leaseFd, data, 0, data.length, 0);
        if (
            data.subarray(0, count).toString('utf8').trim() !==
            evidence.lease_id
        )
            throw new Error('WRITER_LEASE_CONTENT_MISMATCH');
        const db = fsApi.openSync(
            `/proc/self/fd/${parentFd}/${evidence.db_name}`,
            O_RDONLY | O_NOFOLLOW
        );
        try {
            const stat = fsApi.fstatSync(db);
            if ((stat.mode & S_IFMT) !== S_IFREG)
                throw new Error('WRITER_LEASE_DB_NOT_REGULAR');
            if (expectedDb) same(stat, expectedDb[0], expectedDb[1], S_IFREG);
            else expectedDb = [stat.dev, stat.ino];
        } finally {
            fsApi.closeSync(db);
        }
    };
    validate();
    const stop = async () => {
        if (stopped) return;
        stopped = true;
        fsApi.closeSync(parentFd);
        fsApi.closeSync(leaseFd);
    };
    return Object.freeze({
        evidence: Object.freeze({ ...evidence }),
        assertHeld: validate,
        race: async (work) => {
            validate();
            const value = await work();
            validate();
            return value;
        },
        stop,
    });
}
module.exports = { adoptInheritedWriterLease };
