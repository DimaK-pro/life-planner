#!/usr/bin/env node
'use strict';
const dns = require('node:dns').promises,
    crypto = require('node:crypto'),
    fs = require('node:fs'),
    net = require('node:net');
const {
    isPrivateOrReservedIp,
} = require('../../backend/modules/url/ssrfGuard');
function publicAddress(value) {
    return net.isIP(value) !== 0 && !isPrivateOrReservedIp(value);
}
function canonicalAddress(value) {
    if (net.isIPv4(value))
        return value
            .split('.')
            .map((part) => String(Number(part)))
            .join('.');
    if (net.isIPv6(value)) {
        const hostname = new URL(`http://[${value}]/`).hostname;
        return hostname.slice(1, -1).toLowerCase();
    }
    throw new Error('OFFHOST_IP_ADDRESS');
}
function addressList(file, error) {
    const values = fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(canonicalAddress)
        .sort();
    if (
        !values.length ||
        new Set(values).size !== values.length ||
        values.some((value) => net.isIP(value) === 0)
    )
        throw new Error(error);
    return values;
}
async function attest(host, expectedFile, hostAddressesFile) {
    if (
        !/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(
            host
        )
    )
        throw new Error('OFFHOST_DNS_NAME');
    const expected = addressList(expectedFile, 'OFFHOST_EXPECTED_ADDRESSES'),
        hostAddresses = addressList(
            hostAddressesFile,
            'OFFHOST_HOST_ADDRESSES'
        );
    const testException =
            process.env.NODE_ENV === 'test' &&
            process.env.LIFE_PLANNER_ALLOW_TEST_OFFHOST === '1',
        fixture =
            testException && process.env.LIFE_PLANNER_TEST_OFFHOST_ADDRESSES;
    const resolved = [
        ...new Set(
            fixture
                ? fixture.split(',').map(canonicalAddress)
                : (await dns.lookup(host, { all: true, verbatim: true })).map(
                      (row) => canonicalAddress(row.address)
                  )
        ),
    ].sort();
    if (JSON.stringify(resolved) !== JSON.stringify(expected))
        throw new Error('OFFHOST_DNS_PIN_MISMATCH');
    const local = new Set(hostAddresses);
    if (resolved.some((value) => local.has(value)))
        throw new Error('OFFHOST_ADDRESS_IS_LOCAL_HOST');
    if (!testException && resolved.some((value) => !publicAddress(value)))
        throw new Error('OFFHOST_ADDRESS_NOT_SEPARATE_PUBLIC');
    return {
        schema: 'life-planner-offhost-attestation-v1',
        host,
        addresses: resolved,
        connect_address: resolved[0],
        host_addresses_sha256: crypto
            .createHash('sha256')
            .update(`${hostAddresses.join('\n')}\n`)
            .digest('hex'),
    };
}
async function main() {
    process.stdout.write(
        JSON.stringify(
            await attest(process.argv[2], process.argv[3], process.argv[4])
        ) + '\n'
    );
}
if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exit(64);
    });
module.exports = { attest, publicAddress };
