#!/usr/bin/env node
'use strict';
const fs = require('node:fs'),
    net = require('node:net'),
    path = require('node:path');
if (process.env.NODE_ENV !== 'test' || !process.env.LIFE_PLANNER_FAKE_SFTP_ROOT)
    process.exit(64);
const root = path.resolve(process.env.LIFE_PLANNER_FAKE_SFTP_ROOT),
    batchIndex = process.argv.indexOf('-b'),
    hostName = process.argv
        .find((value) => value.startsWith('-oHostName='))
        ?.slice(11),
    hostKeyAlias = process.argv
        .find((value) => value.startsWith('-oHostKeyAlias='))
        ?.slice(15),
    target = process.argv.at(-1),
    alias = target?.split('@').at(-1),
    dnsSwap = process.env.LIFE_PLANNER_FAKE_SFTP_DNS_SWAP;
if (
    batchIndex < 0 ||
    net.isIP(hostName) !== 4 ||
    hostKeyAlias !== alias ||
    hostName === alias ||
    (dnsSwap && (net.isIP(dnsSwap) === 0 || hostName === dnsSwap))
)
    throw new Error('FAKE_SFTP_ATTESTED_ADDRESS_BINDING');
const batch = fs
    .readFileSync(process.argv[batchIndex + 1], 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean);
const remote = (value) => {
    if (!value.startsWith('/')) throw new Error('FAKE_SFTP_REMOTE_ABSOLUTE');
    const resolved = path.resolve(root, `.${value}`);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`))
        throw new Error('FAKE_SFTP_ESCAPE');
    return resolved;
};
const copy = (source, destination) => {
    const st = fs.lstatSync(source);
    if (st.isSymbolicLink()) throw new Error('FAKE_SFTP_SYMLINK');
    if (st.isDirectory()) {
        fs.cpSync(source, destination, {
            recursive: true,
            errorOnExist: true,
            force: false,
            dereference: false,
        });
        const restoreModes = (from, to) => {
            const before = fs.lstatSync(from),
                after = fs.lstatSync(to);
            if (
                before.isSymbolicLink() ||
                after.isSymbolicLink() ||
                before.isDirectory() !== after.isDirectory() ||
                before.isFile() !== after.isFile()
            )
                throw new Error('FAKE_SFTP_COPY_TYPE');
            if (before.isDirectory())
                for (const name of fs.readdirSync(from).sort())
                    restoreModes(path.join(from, name), path.join(to, name));
            fs.chmodSync(to, before.mode & 0o777);
        };
        restoreModes(source, destination);
    } else {
        fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(destination, st.mode & 0o777);
    }
};
const sync = (target) => {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink()) throw new Error('FAKE_SFTP_SYMLINK');
    if (st.isDirectory())
        for (const name of fs.readdirSync(target).sort())
            sync(path.join(target, name));
    const flags =
            fs.constants.O_RDONLY |
            fs.constants.O_NOFOLLOW |
            (st.isDirectory() ? fs.constants.O_DIRECTORY : 0),
        fd = fs.openSync(target, flags);
    try {
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
};
for (const line of batch) {
    const [command, ...parts] = line.split(' ');
    if (parts.some((part) => !part || part.includes('\n')))
        throw new Error('FAKE_SFTP_ARGUMENT');
    if (command === 'mkdir') {
        fs.mkdirSync(remote(parts[0]));
        continue;
    }
    if (command === 'put') {
        const flags = parts[0].startsWith('-') ? parts.shift() : '';
        if (flags && !/^-[fRr]+$/.test(flags))
            throw new Error('FAKE_SFTP_PUT_FLAGS');
        const recursive = flags.includes('R') || flags.includes('r');
        if (parts.length !== 2) throw new Error('FAKE_SFTP_PUT_ARGUMENTS');
        const [source, destinationName] = parts,
            destination = remote(destinationName);
        copy(source, destination);
        if (flags.includes('f')) sync(destination);
        if (recursive !== fs.lstatSync(source).isDirectory())
            throw new Error('FAKE_SFTP_PUT_RECURSION');
        continue;
    }
    if (command === 'get') {
        const recursive = parts[0] === '-r',
            source = remote(recursive ? parts[1] : parts[0]),
            destination = recursive ? parts[2] : parts[1];
        copy(source, destination);
        continue;
    }
    if (command === 'rename') {
        fs.renameSync(remote(parts[0]), remote(parts[1]));
        const parent = fs.openSync(
            path.dirname(remote(parts[1])),
            fs.constants.O_RDONLY |
                fs.constants.O_DIRECTORY |
                fs.constants.O_NOFOLLOW
        );
        try {
            fs.fsyncSync(parent);
        } finally {
            fs.closeSync(parent);
        }
        continue;
    }
    throw new Error(`FAKE_SFTP_COMMAND:${command}`);
}
