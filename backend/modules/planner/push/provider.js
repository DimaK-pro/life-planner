const fs = require('node:fs/promises');
const https = require('node:https');
const net = require('node:net');

function requestOnce({ details, address, httpsRequest, timeoutMs = 10000 }) {
    return new Promise((resolve, reject) => {
        const family = net.isIP(address),
            agent = new https.Agent({
                keepAlive: false,
                maxSockets: 1,
                lookup: (_host, options, callback) =>
                    options?.all
                        ? callback(null, [{ address, family }])
                        : callback(null, address, family),
            });
        let settled = false;
        let responseEnded = false;
        let request;
        let response;
        const absorbLateError = () => undefined;
        const cleanup = () => {
            request?.setTimeout(0);
            // Node can detach IncomingMessage.socket before our 'end' listener.
            // IncomingMessage.setTimeout then dereferences a null socket.
            if (response?.socket) response.setTimeout(0);
            request?.removeListener('error', onRequestError);
            response?.removeListener('error', onResponseError);
            response?.removeListener('end', onResponseEnd);
            response?.removeListener('aborted', onResponseAborted);
            response?.removeListener('close', onResponseClose);
            request?.on('error', absorbLateError);
            response?.on('error', absorbLateError);
            agent.destroy();
        };
        const finish = (fn, value) => {
            if (settled) return false;
            settled = true;
            cleanup();
            fn(value);
            return true;
        };
        const onRequestError = (error) =>
            finish(reject, Object.assign(error, { ambiguous: true }));
        const onResponseError = (error) =>
            finish(reject, Object.assign(error, { ambiguous: true }));
        const onResponseAborted = () =>
            finish(
                reject,
                Object.assign(new Error('PUSH_RESPONSE_ABORTED'), {
                    ambiguous: true,
                })
            );
        const onResponseClose = () => {
            if (!responseEnded)
                finish(
                    reject,
                    Object.assign(new Error('PUSH_RESPONSE_CLOSED'), {
                        ambiguous: true,
                    })
                );
        };
        const onResponseEnd = () => {
            responseEnded = true;
            if (!Number.isInteger(response.statusCode))
                return finish(
                    reject,
                    Object.assign(new Error('PUSH_RESPONSE_STATUS_MISSING'), {
                        ambiguous: true,
                    })
                );
            if (response.statusCode >= 300 && response.statusCode < 400)
                return finish(
                    reject,
                    Object.assign(new Error('PUSH_REDIRECT_FORBIDDEN'), {
                        statusCode: response.statusCode,
                    })
                );
            return finish(resolve, { statusCode: response.statusCode });
        };
        try {
            request = httpsRequest(
                details.endpoint,
                {
                    method: details.method,
                    headers: details.headers,
                    agent,
                },
                (incoming) => {
                    response = incoming;
                    response.once('error', onResponseError);
                    response.once('aborted', onResponseAborted);
                    response.once('close', onResponseClose);
                    response.setTimeout(timeoutMs, () => {
                        const error = Object.assign(
                            new Error('PUSH_RESPONSE_TIMEOUT'),
                            { ambiguous: true }
                        );
                        finish(reject, error);
                        response.destroy(error);
                    });
                    response.resume();
                    response.once('end', onResponseEnd);
                }
            );
        } catch (error) {
            agent.destroy();
            reject(error);
            return;
        }
        request.setTimeout(timeoutMs, () => {
            const error = Object.assign(new Error('PUSH_REQUEST_TIMEOUT'), {
                ambiguous: true,
            });
            finish(reject, error);
            request.destroy(error);
        });
        request.once('error', onRequestError);
        request.end(details.body);
    });
}

function createPushProvider({
    nodeEnv,
    sinkPath = '',
    webPush,
    validate,
    httpsRequest = https.request,
    requestTimeoutMs = 10000,
}) {
    if (sinkPath && nodeEnv !== 'test')
        throw new Error('TEST_PUSH_SINK_FORBIDDEN');
    return {
        async send(subscription, payload) {
            // Providers rotate public IPs. Validate all current answers on each
            // send and pin one for this request only, preserving TLS by hostname.
            const current = await validate(subscription.endpoint);
            if (sinkPath) {
                await fs.appendFile(sinkPath, `${JSON.stringify(payload)}\n`, {
                    mode: 0o600,
                });
                return { statusCode: 201 };
            }
            const details = webPush.generateRequestDetails(
                {
                    endpoint: subscription.endpoint,
                    keys: subscription.keys,
                },
                JSON.stringify(payload),
                { TTL: 600, urgency: 'normal' }
            );
            if (details.endpoint !== subscription.endpoint)
                throw new Error('PUSH_ENDPOINT_MISMATCH');
            return requestOnce({
                details,
                address: current.addresses[0],
                httpsRequest,
                timeoutMs: requestTimeoutMs,
            });
        },
    };
}

module.exports = { createPushProvider, requestOnce };
