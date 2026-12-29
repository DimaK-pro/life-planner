'use strict';

const dns = require('dns');
const net = require('net');

class UnsafeUrlError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UnsafeUrlError';
    }
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_PORTS = new Set(['', '80', '443']);

// Private, loopback, link-local, and other non-routable IPv4 ranges that
// must never be reachable via a user-supplied URL (RFC 1918, RFC 5735,
// RFC 6598, cloud metadata endpoints, etc).
const PRIVATE_IPV4_RANGES = [
    '0.0.0.0/8',
    '10.0.0.0/8',
    '100.64.0.0/10',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '172.16.0.0/12',
    '192.0.0.0/24',
    '192.0.2.0/24',
    '192.168.0.0/16',
    '198.18.0.0/15',
    '198.51.100.0/24',
    '203.0.113.0/24',
    '224.0.0.0/4',
    '240.0.0.0/4',
];

function ipv4ToLong(ip) {
    return (
        ip
            .split('.')
            .reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0
    );
}

function isIpv4InCidr(ip, cidr) {
    const [range, bitsStr] = cidr.split('/');
    const bits = parseInt(bitsStr, 10);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipv4ToLong(ip) & mask) === (ipv4ToLong(range) & mask);
}

function globallyRoutableIpv4(ip) {
    const parts = ip.split('.').map(Number);
    if (
        parts.length !== 4 ||
        parts.some(
            (value) => !Number.isInteger(value) || value < 0 || value > 255
        )
    )
        return false;
    const [a, b, c, d] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 0 && c === 0) return d === 9 || d === 10;
    if (a === 192 && b === 0 && c === 2) return false;
    if (
        a === 192 &&
        ((b === 31 && c === 196) ||
            (b === 52 && c === 193) ||
            (b === 88 && c === 99) ||
            (b === 175 && c === 48))
    )
        return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
}
function isPrivateIpv4(ip) {
    return !globallyRoutableIpv4(ip);
}

// Expands a colon-separated IPv6 address (with optional "::" compression)
// into its 8 constituent 16-bit groups, or null if malformed.
function expandIpv6Groups(address) {
    const parts = address.split('::');
    if (parts.length > 2) {
        return null;
    }

    const parseGroups = (segment) => (segment === '' ? [] : segment.split(':'));

    if (parts.length === 1) {
        const groups = parseGroups(parts[0]);
        return groups.length === 8 ? groups.map((g) => parseInt(g, 16)) : null;
    }

    const head = parseGroups(parts[0]);
    const tail = parseGroups(parts[1]);
    const missing = 8 - head.length - tail.length;
    if (missing < 0) {
        return null;
    }
    return [...head, ...Array(missing).fill('0'), ...tail].map((g) =>
        parseInt(g, 16)
    );
}

// Pulls the embedded IPv4 address out of an IPv4-mapped IPv6 address
// (::ffff:a.b.c.d), whichever textual form it's written in. The WHATWG URL
// parser normalizes these to pure hex groups (::ffff:127.0.0.1 becomes
// ::ffff:7f00:1) rather than keeping the dotted form, so both must be
// checked or that normalized form slips past the guard undetected.
function extractEmbeddedIpv4(normalized) {
    const dottedMatch = normalized.match(
        /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/
    );
    if (dottedMatch) {
        return dottedMatch[1];
    }

    const groups = expandIpv6Groups(normalized);
    if (!groups || groups[5] !== 0xffff) {
        return null;
    }
    if ([0, 1, 2, 3, 4].some((i) => groups[i] !== 0)) {
        return null;
    }

    const high = groups[6];
    const low = groups[7];
    return [
        (high >> 8) & 0xff,
        high & 0xff,
        (low >> 8) & 0xff,
        low & 0xff,
    ].join('.');
}

function globallyRoutableIpv6(ip) {
    const normalized = ip.toLowerCase(),
        groups = expandIpv6Groups(normalized);
    if (!groups) return false;
    const first = groups[0],
        second = groups[1];
    if ((first & 0xe000) !== 0x2000) return false;
    if (first === 0x2001 && second < 0x0200) return false;
    if (first === 0x2001 && second === 0x0db8) return false;
    if (
        first === 0x2002 ||
        first === 0x3ffe ||
        (first === 0x3fff && (second & 0xf000) === 0)
    )
        return false;
    return true;
}
function isPrivateIpv6(ip) {
    return !globallyRoutableIpv6(ip);
}

function isPrivateOrReservedIp(ip) {
    if (net.isIPv4(ip)) {
        return isPrivateIpv4(ip);
    }
    if (net.isIPv6(ip)) {
        return isPrivateIpv6(ip);
    }
    // Not a recognizable IP - fail closed.
    return true;
}

async function resolvePublicAddresses(
    hostname,
    { lookup = dns.promises.lookup } = {}
) {
    let rows;
    try {
        rows = await lookup(hostname, { all: true, verbatim: true });
    } catch {
        throw new UnsafeUrlError(`Could not resolve host: ${hostname}`);
    }
    const addresses = [
        ...new Set((rows || []).map(({ address }) => address)),
    ].sort();
    if (addresses.length === 0 || addresses.some(isPrivateOrReservedIp))
        throw new UnsafeUrlError(
            `Refusing private, reserved, or empty resolution: ${hostname}`
        );
    return addresses;
}
async function assertPublicHostname(
    hostname,
    { lookup = dns.promises.lookup } = {}
) {
    const bareHostname =
        hostname.startsWith('[') && hostname.endsWith(']')
            ? hostname.slice(1, -1)
            : hostname;
    if (net.isIP(bareHostname)) {
        if (isPrivateOrReservedIp(bareHostname))
            throw new UnsafeUrlError(
                `Refusing to fetch private/reserved address: ${bareHostname}`
            );
        return [bareHostname];
    }
    return resolvePublicAddresses(hostname, { lookup });
}

// Validates a URL is safe to fetch server-side: http(s) only, standard
// ports only, and resolves to a public (non-private/reserved) address.
// Must be called again on every redirect hop, not just the initial URL.
async function resolveSafeUrlAddresses(urlLike, options = {}) {
    let addresses;
    await assertSafeUrl(urlLike, {
        ...options,
        onAddresses: (value) => {
            addresses = value;
        },
    });
    return addresses;
}
async function assertSafeUrl(urlLike, options = {}) {
    const parsed = typeof urlLike === 'string' ? new URL(urlLike) : urlLike;
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol))
        throw new UnsafeUrlError(`Unsupported protocol: ${parsed.protocol}`);
    if (!ALLOWED_PORTS.has(parsed.port))
        throw new UnsafeUrlError(`Unsupported port: ${parsed.port}`);
    const addresses = await assertPublicHostname(parsed.hostname, options);
    if (options.onAddresses) options.onAddresses(addresses);
    return parsed;
}

module.exports = {
    UnsafeUrlError,
    assertSafeUrl,
    isPrivateOrReservedIp,
    resolvePublicAddresses,
    resolveSafeUrlAddresses,
};
