'use strict';
function bindWriterLeaseToServer({ server, writerLease }) {
    if (!writerLease) return;
    let released = false;
    server.once('close', () => {
        if (released) return;
        released = true;
        void writerLease.stop();
    });
}
module.exports = { bindWriterLeaseToServer };
