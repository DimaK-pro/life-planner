const net = require('node:net');
const dns = require('node:dns').promises;
const {
    isPrivateOrReservedIp,
    resolveSafeUrlAddresses,
} = require('../../url/ssrfGuard');

function invalidEndpoint() {
    const error = new Error('INVALID_PUSH_ENDPOINT');
    error.code = 'INVALID_PUSH_ENDPOINT';
    error.status = 422;
    return error;
}

function createEndpointResolver({ nodeEnv, mapping = '' }) {
    if (!mapping)
        return async (hostname) =>
            (await dns.lookup(hostname, { all: true, verbatim: true })).map(
                ({ address }) => address
            );
    if (nodeEnv !== 'test') throw new Error('TEST_PUSH_DNS_FORBIDDEN');
    const parts = mapping.split('=');
    if (parts.length !== 2 || !parts[0] || !net.isIP(parts[1]))
        throw new Error('TEST_PUSH_DNS_INVALID');
    return async (hostname) => {
        if (hostname !== parts[0])
            throw new Error('TEST_PUSH_DNS_HOST_MISMATCH');
        return [parts[1]];
    };
}

async function validatePushEndpoint(endpoint, { allowedHosts, resolve }) {
    let url;
    try {
        url = new URL(endpoint);
    } catch {
        throw invalidEndpoint();
    }
    const hostname = url.hostname.toLowerCase();
    if (
        url.protocol !== 'https:' ||
        (url.port && url.port !== '443') ||
        url.username ||
        url.password ||
        url.hash ||
        net.isIP(hostname) ||
        !allowedHosts.has(hostname)
    )
        throw invalidEndpoint();
    let addresses;
    try {
        addresses = await resolveSafeUrlAddresses(url, {
            lookup: async () =>
                [...new Set(await resolve(hostname))]
                    .sort()
                    .map((address) => ({ address })),
        });
    } catch {
        throw invalidEndpoint();
    }
    if (addresses.length === 0 || addresses.some(isPrivateOrReservedIp))
        throw invalidEndpoint();
    return { endpoint: url.toString(), hostname, addresses };
}

// A local validation or transport error says nothing about a subscription's
// lifetime. Only a completed response from the push service can retire it.
function subscriptionExpired(result) {
    return (
        result.status === 'fulfilled' &&
        [404, 410].includes(result.value.statusCode)
    );
}

module.exports = {
    subscriptionExpired,
    createEndpointResolver,
    invalidEndpoint,
    validatePushEndpoint,
};
