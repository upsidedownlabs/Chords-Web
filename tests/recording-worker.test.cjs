// node --test tests/recording-worker.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const JSZip = require('jszip');
const { readFileSync } = require('node:fs');
const idb = require('fake-indexeddb');
const integration = (name, fn) => test(name, { timeout: 5000 }, fn);

function worker(indexedDB = new idb.IDBFactory()) {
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

integration('raw startup ADC counts are labelled even for selected channels', async () => {
    const send = worker();
    const filename = 'startup.csv';
    await send('write', { filename, rawADC: true, data: [[0, 1024, 1234]] });
    const csv = await send('saveDataByFilename', { filename, selectedChannels: [2] });
    assert.equal(await csv.blob.text(), 'Counter,Channel2_ADC_counts\n0,1234');
});

// Queue a real writer on a second connection immediately behind the first
// export read. Any later transaction would see the writer's changes.
async function raceExport(t, indexedDB, startExport, mutate) {
    const other = await new Promise((resolve, reject) => {
        const open = indexedDB.open('ChordsRecordings');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    t.after(() => other.close());
    const { transaction } = idb.IDBDatabase.prototype;
    let write;
    t.mock.method(idb.IDBDatabase.prototype, 'transaction', function (...args) {
        const read = transaction.apply(this, args);
        if (!write && read.mode === 'readonly') {
            const tx = transaction.call(other, ['FileMetadata', 'DataChunks'], 'readwrite');
            write = new Promise((resolve, reject) => {
                tx.oncomplete = () => resolve();
                tx.onabort = () => reject(tx.error);
                mutate(tx.objectStore('FileMetadata'), tx.objectStore('DataChunks'));
            });
        }
        return read;
    });
    const reply = await startExport();
    assert.ok(write);
    await write;
    assert.equal(reply.success, true, reply.error);
    return reply.blob;
}

integration('CSV keeps the original partial chunk during a concurrent append', async t => {
    const indexedDB = new idb.IDBFactory();
    const send = worker(indexedDB);
    const filename = 'A.csv';
    const payload = { filename, selectedChannels: [1] };
    await send('write', { filename, data: [[0, 1]] });
    const blob = await raceExport(t, indexedDB, () => send('saveDataByFilename', payload), (files, chunks) => {
        files.put({ filename, totalChunks: 1, totalRecords: 2 });
        chunks.put({ filename, chunkIndex: 0, data: [[0, 1], [1, 2]] });
    });
    assert.equal(await blob.text(), 'Counter,Channel1\n0,1');
    assert.equal(await (await send('saveDataByFilename', payload)).blob.text(), 'Counter,Channel1\n0,1\n1,2');
});

integration('ZIP keeps both original names and rows during a concurrent paired rename', async t => {
    const indexedDB = new idb.IDBFactory();
    const send = worker(indexedDB);
    const pair = [
        { filename: 'A.csv', data: [[0, 1]] },
        { filename: 'A-Accel.csv', data: [[0, 2, 3, 4]], columns: ['X', 'Y', 'Z'] },
    ];
    for (const file of pair) await send('write', file);
    const blob = await raceExport(t, indexedDB, () => send('saveAsZip', { selectedChannels: [1] }), (files, chunks) => {
        for (const { filename, data, columns } of pair) {
            const renamed = filename.replace(/^A/, 'B');
            files.delete(filename);
            chunks.delete([filename, 0]);
            files.add({ filename: renamed, totalChunks: 1, totalRecords: 1, columns });
            chunks.add({ filename: renamed, chunkIndex: 0, data });
        }
    });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    assert.equal(await zip.file('A/A.csv').async('string'), 'Counter,Channel1\n0,1');
    assert.equal(await zip.file('A/A-Accel.csv').async('string'), 'Counter,X,Y,Z\n0,2,3,4');
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, ['B-Accel.csv', 'B.csv']);
});

// A request can succeed before the transaction aborts (e.g. storage quota).
function abortMetadataWrite(filename) {
    const prototype = idb.IDBObjectStore.prototype;
    const put = prototype.put;
    prototype.put = function (value, ...args) {
        const request = put.call(this, value, ...args);
        if (this.name === 'FileMetadata' && value.filename === filename) {
            request.addEventListener('success', () => this.transaction.abort());
        }
        return request;
    };
    return () => { prototype.put = put; };
}

integration('aborted append rolls back rows, reports failure and permits a later write', async () => {
    const send = worker();
    const filename = 'A.csv';
    await send('write', { filename, data: [[1, 1]] });
    const restore = abortMetadataWrite(filename);
    try {
        const failed = await send('write', { filename, data: [[2, 2]] });
        assert.equal(failed.success, false);
        assert.ok(failed.error);
    } finally { restore(); }
    await send('write', { filename, data: [[3, 3]] });
    const file = await send('saveDataByFilename', { filename, selectedChannels: [1] });
    assert.equal(await file.blob.text(), 'Counter,Channel1\n1,1\n3,3');
});

integration('rename abort rolls back both moved chunks and preserves the original CSVs', async t => {
    const send = worker();
    const files = ['A.csv', 'A-Accel.csv'];
    const channel = await send('write', { filename: files[0], data: [[0, 1], [1, 2]] });
    const accel = await send('write', { filename: files[1], data: [[0, 3, 4, 5]], columns: ['X', 'Y', 'Z'] });
    assert.equal(channel.success, true, channel.error);
    assert.equal(accel.success, true, accel.error);

    // Abort after both source deletes succeed, with the target copies already written.
    const deleted = [];
    const { delete: deleteChunk } = idb.IDBCursor.prototype;
    t.mock.method(idb.IDBCursor.prototype, 'delete', function () {
        const [filename] = this.primaryKey;
        const tx = this.source.objectStore.transaction;
        const request = deleteChunk.call(this);
        request.addEventListener('success', () => {
            deleted.push(filename);
            if (filename === files[1]) tx.abort();
        });
        return request;
    });

    const reply = await send('renameRecording', { files, base: 'A', newBase: 'B' });
    assert.equal(reply.success, false);
    assert.deepEqual(deleted, files);
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, ['A-Accel.csv', 'A.csv']);
    for (const [filename, expected] of [
        [files[0], 'Counter,Channel1\n0,1\n1,2'],
        [files[1], 'Counter,X,Y,Z\n0,3,4,5'],
    ]) {
        const csv = await send('saveDataByFilename', { filename, selectedChannels: [1] });
        assert.equal(csv.success, true, csv.error);
        assert.equal(await csv.blob.text(), expected);
    }
});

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

integration('delete removes the chunks too and a failed export does not stall the queue', async () => {
    const send = worker();
    const filename = 'A.csv';
    await send('write', { filename, data: [[0, 1]] });
    await send('write', { filename: 'B.csv', data: [[0, 2]] });
    await send('deleteFile', { filename });
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, ['B.csv']);
    assert.equal((await send('saveDataByFilename', { filename, selectedChannels: [1] })).success, false);
    assert.equal((await send('write', { filename, data: [[0, 3]] })).success, true);
    await send('deleteAll');
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, []);
    assert.equal((await send('write', { filename, data: [[0, 4]] })).success, true);
});

integration('mixed sessions default to each file’s own channels for CSV and ZIP', async () => {
    const send = worker();
    const files = [
        ['Wide.csv', [3, 11, 22, 33, 44], 'Counter,Channel1,Channel2,Channel3,Channel4\n3,11,22,33,44'],
        ['Single.csv', [4, 55], 'Counter,Channel1\n4,55'],
    ];
    for (const [filename, row] of files) await send('write', { filename, data: [row] });
    const archive = await send('saveAsZip');
    assert.ok(archive.success, archive.error);
    const zip = await JSZip.loadAsync(await archive.blob.arrayBuffer());
    for (const [filename, , expected] of files) {
        const csv = await send('saveDataByFilename', { filename });
        assert.equal(await csv.blob.text(), expected);
        assert.equal(await zip.file(`${filename.slice(0, -4)}/${filename}`).async('string'), expected);
    }
    const selected = await send('saveDataByFilename', { filename: 'Wide.csv', selectedChannels: [4, 2] });
    assert.equal(await selected.blob.text(), 'Counter,Channel4,Channel2\n3,44,22');
    assert.equal((await send('saveDataByFilename', { filename: 'Single.csv', selectedChannels: [4] })).success, false);
});

// Synthetic legacy snapshots only: never open a browser database.
async function legacyFixture(t, mutate) {
    const factory = new idb.IDBFactory();
    const send = worker(factory);
    await send('write', { filename: 'A.csv', data: [[0, 10]] });
    const db = await new Promise((resolve, reject) => {
        const req = factory.open('ChordsRecordings');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    t.after(() => db.close());
    await new Promise((resolve, reject) => {
        const tx = db.transaction(['FileMetadata', 'DataChunks'], 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
        mutate(tx.objectStore('FileMetadata'), tx.objectStore('DataChunks'));
    });
    return { send, db };
}

for (const [problem, mutate] of [
    ['extra chunk', (_, chunks) => chunks.add({ filename: 'A.csv', chunkIndex: 7, data: [[1, 11]] })],
    ['missing chunk', (_, chunks) => chunks.delete(['A.csv', 0])],
    ['wrong index', (_, chunks) => {
        chunks.delete(['A.csv', 0]);
        chunks.add({ filename: 'A.csv', chunkIndex: 1, data: [[0, 10]] });
    }],
    ['invalid value', (_, chunks) => chunks.put({ filename: 'A.csv', chunkIndex: 0, data: [[0, undefined]] })],
    ['row mismatch', files => files.put({ filename: 'A.csv', totalRecords: 2, totalChunks: 1 })],
]) {
    integration(`normal CSV and ZIP refuse ${problem} without returning a blob`, async t => {
        const { send } = await legacyFixture(t, mutate);
        for (const action of ['saveDataByFilename', 'saveAsZip']) {
            const reply = await send(action, { filename: 'A.csv' });
            assert.equal(reply.success, false);
            assert.match(reply.error, /A\.csv/);
            assert.equal(reply.blob, undefined);
        }
    });
}

integration('ZIP refuses unlisted orphan chunks; healthy individual CSV remains available', async t => {
    const { send } = await legacyFixture(t, (_, chunks) => {
        chunks.add({ filename: 'B.csv', chunkIndex: 0, data: [[0, 20]] });
    });
    assert.equal((await send('saveAsZip')).success, false);
    assert.equal((await send('saveDataByFilename', { filename: 'A.csv' })).success, true);
});

integration('explicit recovery includes orphan and mismatched rows in key order, read-only', async t => {
    const { send, db } = await legacyFixture(t, (files, chunks) => {
        files.put({ filename: 'A.csv', totalChunks: 1, totalRecords: 2 });
        chunks.add({ filename: 'A.csv', chunkIndex: 5, data: [[2, 30], [3, 40]] });
        chunks.add({ filename: 'Lost.csv', chunkIndex: 1, data: [[7, 1, 2, 3]] });
    });
    const snapshot = () => {
        const tx = db.transaction(['FileMetadata', 'DataChunks']);
        return Promise.all(['FileMetadata', 'DataChunks'].map(name => new Promise((resolve, reject) => {
            const req = tx.objectStore(name).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        })));
    };
    const before = await snapshot();
    const transactions = t.mock.method(idb.IDBDatabase.prototype, 'transaction');
    const reply = await send('saveRecoveryZip');
    assert.ok(reply.success, reply.error);
    assert.deepEqual(transactions.mock.calls.map(c => c.result.mode), ['readonly']);
    assert.deepEqual(await snapshot(), before);
    const zip = await JSZip.loadAsync(await reply.blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file('RECOVERY.json').async('string'));
    assert.match(manifest.warning, /incomplete/i);
    assert.equal(manifest.metadata[0].totalRecords, 2);
    assert.deepEqual(manifest.chunks.map(c => [c.filename, c.chunkIndex, c.rows]), [
        ['A.csv', 0, 1], ['A.csv', 5, 2], ['Lost.csv', 1, 1],
    ]);
    assert.deepEqual(await Promise.all(manifest.chunks.map(c => zip.file(c.path).async('string'))), [
        'Counter,Value1\n0,10', 'Counter,Value1\n2,30\n3,40', 'Counter,Value1,Value2,Value3\n7,1,2,3',
    ]);
    assert.equal((await send('saveAsZip')).success, false);
});

integration('recovery works with orphan rows alone and no metadata', async t => {
    const { send } = await legacyFixture(t, files => files.clear());
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, []);
    assert.equal((await send('saveRecoveryZip')).success, true);
});

integration('recovery never creates a missing database', async () => {
    const factory = new idb.IDBFactory();
    const reply = await worker(factory)('saveRecoveryZip');
    assert.equal(reply.success, false);
    assert.deepEqual(await factory.databases(), []);
});
