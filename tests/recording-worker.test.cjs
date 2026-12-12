// Optional integration suite: npm install --no-save --package-lock=false fake-indexeddb@6
// node --test tests/recording-worker.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const JSZip = require('jszip');
const { readFileSync } = require('node:fs');
let idb;
try { idb = require('fake-indexeddb'); } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
const integration = (name, fn) => test(name, { skip: !idb && 'requires fake-indexeddb@6', timeout: 5000 }, fn);

function worker() {
    const indexedDB = new idb.IDBFactory();
    const { outputText } = ts.transpileModule(readFileSync('workers/indexedDBWorker.ts', 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
    });
    const replies = [];
    const self = { postMessage: reply => replies.shift()(reply) };
    new Function('self', 'indexedDB', 'IDBKeyRange', 'exports', 'require', outputText)(self, indexedDB, idb.IDBKeyRange, {}, require);
    let requestId = 0;
    return (action, payload = {}) => new Promise(resolve => {
        replies.push(resolve);
        self.onmessage({ data: { action, requestId: ++requestId, ...payload } });
    });
}

integration('queued partial writes, paired rename collision, CSV and ZIP retain order and columns', async () => {
    const send = worker();
    const files = ['A.csv', 'A-Accel.csv'];
    const selectedChannels = [2, 1];
    const rows = Array.from({ length: 1020 }, (_, i) => [i, i + 1, i + 2]);
    const replies = await Promise.all([
        send('write', { filename: 'B.csv', data: [[0, 0, 0]] }),
        ...[0, 500, 1000].map(i => send('write', { filename: files[0], data: rows.slice(i, i + 500) })),
        send('write', { filename: files[1], data: [[0, -1, 2, 3]], columns: ['X', 'Y', 'Z'] }),
        send('renameRecording', { base: 'A', newBase: 'B', files }),
        send('saveDataByFilename', { filename: 'B-1.csv', selectedChannels }),
        send('saveAsZip', { selectedChannels }),
    ]);
    assert.deepEqual(replies.map(r => r.requestId), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(replies[5].renamed, ['B-1.csv', 'B-1-Accel.csv']);
    const csv = ['Counter,Channel2,Channel1', ...rows.map(([n, a, b]) => `${n},${b},${a}`)].join('\n');
    assert.equal(await replies[6].blob.text(), csv);
    const zip = await JSZip.loadAsync(await replies[7].blob.arrayBuffer());
    assert.equal(await zip.file('B-1/B-1.csv').async('string'), csv);
    assert.equal(await zip.file('B-1/B-1-Accel.csv').async('string'), 'Counter,X,Y,Z\n0,-1,2,3');
});
