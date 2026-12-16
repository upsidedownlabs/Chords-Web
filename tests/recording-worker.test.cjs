// node --test tests/recording-worker.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const JSZip = require('jszip');
const { readFileSync } = require('node:fs');
const idb = require('fake-indexeddb');
const integration = (name, fn) => test(name, { timeout: 5000 }, fn);

// A fake IndexedDB factory represents a separate browser origin. Scope real
// Web Locks the same way; two workers sharing one factory still contend.
const origins = new WeakMap();
function worker(indexedDB = new idb.IDBFactory(), locks = true) {
    if (!origins.has(indexedDB)) origins.set(indexedDB, crypto.randomUUID());
    const nav = { locks: locks === true ? globalThis.navigator?.locks && { request: (key, ...args) =>
        navigator.locks.request(origins.get(indexedDB) + ':' + key, ...args) } : locks };
    const { outputText } = ts.transpileModule(readFileSync('workers/indexedDBWorker.ts', 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 },
    });
    const replies = [];
    const self = { postMessage: reply => replies.shift()(reply) };
    new Function('self', 'indexedDB', 'IDBKeyRange', 'exports', 'require', 'navigator', 'globalThis', outputText)(
        self, indexedDB, idb.IDBKeyRange, {}, require, nav, { navigator: nav });
    let requestId = 0;
    return (action, payload = {}) => new Promise(resolve => {
        replies.push(resolve);
        self.onmessage({ data: { action, requestId: ++requestId, ...payload } });
    });
}

integration('ZIP keeps the device configuration captured with a raw recording',async()=>{
    const send=worker();
    const acquisition={profile:1,channels:3,signal:500,xyz:0,bits:12,transport:'BLE'};
    await send('write',{filename:'Lite.csv',data:[[0,1,2,4095]],rawADC:true,acquisition});
    const reply=await send('saveAsZip');
    const zip=await JSZip.loadAsync(await reply.blob.arrayBuffer());
    assert.deepEqual(JSON.parse(await zip.file('Lite/Lite.json').async('string')), acquisition);
});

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

integration('unrepresentable timing cannot break recovery or silently turn into null samples', async t => {
    const { send } = await legacyFixture(t, (_, chunks) => {
        chunks.put({ filename: 'A.csv', chunkIndex: 0, data: [[0, 10], [1, 20], [2, 30]],
            timing: [[10, NaN, 0], [11, 100n, 0], [12, 120, 1]] });
    });
    const reply = await send('saveRecoveryZip');
    assert.ok(reply.success, reply.error);
    const zip = await JSZip.loadAsync(await reply.blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file('RECOVERY.json').async('string'));
    const [chunk] = manifest.chunks;
    assert.equal(await zip.file(chunk.path).async('string'), 'Counter,Value1\n0,10\n1,20\n2,30');
    assert.equal(chunk.unalignedTiming, undefined);
    assert.deepEqual(chunk.recoveredTiming, [{ timingIndex: 2, values: [12, 120, 1] }]);
    assert.deepEqual(chunk.skippedTimingIndices, [0, 1]);
    assert.ok(chunk.timingError);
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

integration('recovery records unreadable chunks and original skipped row indices while salvaging later rows', async t => {
    const filename = 'A.csv';
    const { send } = await legacyFixture(t, (_, chunks) => {
        chunks.put({ filename, chunkIndex: 0, data: null });
        chunks.add({ filename, chunkIndex: 1, data: [null, [1, 11], [2, NaN], [3, 33]],
            timing: [[40, 400, 0], [41, 410, 1], [42, 420, 2], [43, 430, 3]] });
        chunks.add({ filename, chunkIndex: 2, data: ['invalid', []] });
        chunks.add({ filename, chunkIndex: 3, data: [[7, 17]] });
        chunks.add({ filename, chunkIndex: 4, data: [[8, 18], [9, 19]], timing: [[80, 800, 0]] });
    });
    const clone = globalThis.structuredClone;
    t.mock.method(globalThis, 'structuredClone', (value, ...args) => {
        if (value?.filename === filename && value.chunkIndex === 3) throw new Error('Chunk read failed');
        return clone(value, ...args);
    });
    const reply = await send('saveRecoveryZip');
    assert.ok(reply.success, reply.error);
    const zip = await JSZip.loadAsync(await reply.blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file('RECOVERY.json').async('string'));
    assert.deepEqual(manifest.skippedChunks.map(c => [c.filename, c.chunkIndex]), [
        [filename, 0], [filename, 2], [filename, 3],
    ]);
    for (const chunk of manifest.skippedChunks) assert.ok(chunk.error);
    assert.match(manifest.skippedChunks[2].error, /Chunk read failed/);
    assert.deepEqual(manifest.chunks.map(c => [c.chunkIndex, c.rows]), [[1, 2], [4, 2]]);
    const [partial, untimed] = manifest.chunks;
    for (const [chunk, indices] of [[partial, [0, 2]], [manifest.skippedChunks[1], [0, 1]]]) {
        assert.deepEqual(chunk.skippedRows.map(r => r.rowIndex), indices);
        for (const row of chunk.skippedRows) assert.ok(row.error);
    }
    assert.equal(await zip.file(partial.path).async('string'),
        'Counter,Sequence,Device_us,Flags,Value1\n1,41,410,1,11\n3,43,430,3,33');
    assert.equal(await zip.file(untimed.path).async('string'), 'Counter,Value1\n8,18\n9,19');
    assert.deepEqual(untimed.unalignedTiming, [[80, 800, 0]]);
    assert.match(untimed.timingError, /timing/i);
    assert.equal((await send('saveAsZip')).success, false);
});
const pair = ['Run.csv', 'Run-Accel.csv'];
async function expectBlocked(send, files) {
    for (const filename of files) {
        const csv = await send('saveDataByFilename', { filename });
        assert.equal(csv.success, false);
        assert.match(csv.error, /incomplete/i);
        assert.equal(csv.blob, undefined);
    }
    const zip = await send('saveAsZip');
    assert.equal(zip.success, false);
    assert.equal(zip.blob, undefined);
}

integration('open pair survives worker loss; a replacement cannot certify or overwrite it', async () => {
    const factory = new idb.IDBFactory();
    const send = worker(factory);
    const begin = await send('beginRecording', { files: pair });
    assert.ok(begin.success, begin.error);
    for (const filename of pair) assert.ok((await send('write', { filename, data: [[0, 4]] })).success);
    const restart = worker(factory);
    assert.equal((await restart('finishRecording', { files: pair, interrupted: false })).success, false);
    assert.equal((await restart('beginRecording', { files: pair })).success, false);
    await expectBlocked(restart, pair);
    assert.ok((await restart('saveRecoveryZip')).success);
});

integration('empty signal finish broadcasts after deletion commits despite reporting no samples', async t => {
    const db = new idb.IDBFactory();
    const owner = worker(db), other = worker(db);
    const files = [pair[0]];
    assert.ok((await owner('beginRecording', { files })).success);
    const events = [];
    const remove = idb.IDBObjectStore.prototype.delete;
    t.mock.method(idb.IDBObjectStore.prototype, 'delete', function (key) {
        if (this.name === 'FileMetadata' && key === files[0]) {
            this.transaction.addEventListener('complete', () => events.push('committed'));
        }
        return remove.call(this, key);
    });
    t.mock.method(BroadcastChannel.prototype, 'postMessage', function (action) {
        events.push([this.name, action]);
    });
    const stop = await owner('finishRecording', { files, interrupted: false });
    assert.equal(stop.success, false);
    assert.match(stop.error, /no recording samples/i);
    assert.deepEqual((await other('listRecordings')).recordings, []);
    assert.deepEqual(events, ['committed', ['ChordsRecordings:changed', 'finishRecording']]);
});

integration('interrupted empty pair keeps both reservations without broadcasting a finish', async t => {
    const db = new idb.IDBFactory();
    const owner = worker(db), other = worker(db);
    assert.ok((await owner('beginRecording', { files: pair })).success);
    const broadcast = t.mock.method(BroadcastChannel.prototype, 'postMessage', () => {});
    const stop = await owner('finishRecording', { files: pair, interrupted: true, requirePair: true });
    assert.equal(stop.success, false);
    assert.equal(broadcast.mock.callCount(), 0);
    await expectBlocked(other, pair);
});
integration('queued clean finish drops empty partner and preserves first batch schema through rename', async () => {
    const send = worker();
    const replies = await Promise.all([
        send('beginRecording', { files: pair }),
        send('write', { filename: pair[1], data: [[1, 2, 3, 4]], columns: ['X', 'Y', 'Z'] }),
        send('finishRecording', { files: pair, interrupted: false }),
        send('renameRecording', { files: pair, base: 'Run', newBase: 'Clean' }),
        send('saveAsZip'),
    ]);
    for (const reply of replies) assert.ok(reply.success, `${reply.action}: ${reply.error}`);
    assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, ['Clean-Accel.csv']);
    const zip = await JSZip.loadAsync(await replies.at(-1).blob.arrayBuffer());
    assert.equal(await zip.file('Clean/Clean-Accel.csv').async('string'), 'Counter,X,Y,Z\n1,2,3,4');
});
integration('aborted middle batch poisons both streams despite later commits, rename and reload', async () => {
    const factory = new idb.IDBFactory();
    const send = worker(factory);
    assert.ok((await send('beginRecording', { files: pair })).success);
    for (const filename of pair) assert.ok((await send('write', { filename, data: [[1, 1]] })).success);
    const restore = abortMetadataWrite(pair[1]);
    try {
        assert.equal((await send('write', { filename: pair[1], data: [[2, 2]] })).success, false);
    } finally { restore(); }
    assert.ok((await send('write', { filename: pair[1], data: [[3, 3]] })).success);
    assert.equal((await send('finishRecording', { files: pair, interrupted: false })).success, false);
    const renamed = await send('renameRecording', { files: pair, base: 'Run', newBase: 'Broken' });
    assert.deepEqual(renamed.renamed, ['Broken.csv', 'Broken-Accel.csv']);
    const restart = worker(factory);
    await expectBlocked(restart, renamed.renamed);
    const recovery = await restart('saveRecoveryZip');
    const archive = await JSZip.loadAsync(await recovery.blob.arrayBuffer());
    const manifest = JSON.parse(await archive.file('RECOVERY.json').async('string'));
    const chunk = manifest.chunks.find(c => c.filename === 'Broken-Accel.csv');
    assert.equal(await archive.file(chunk.path).async('string'), 'Counter,Value1\n1,1\n3,3');
});
integration('aborted reservation leaves neither file and queued writes cannot bypass begin', async () => {
    const send = worker();
    const restore = abortMetadataWrite(pair[1]);
    try {
        const [begin, write] = await Promise.all([
            send('beginRecording', { files: pair }),
            send('write', { filename: pair[0], data: [[0, 1]] }),
        ]);
        assert.equal(begin.success, false);
        assert.equal(write.success, false);
        assert.deepEqual((await send('getFileCountFromIndexedDB')).allData, []);
    } finally { restore(); }
    assert.ok((await send('beginRecording', { files: pair })).success);
});
for (const reason of ['interrupted', 'partial finish', 'finish abort', 'first batch abort']) {
    integration(`${reason} cannot release either reservation`, async () => {
        const factory = new idb.IDBFactory();
        const send = worker(factory);
        assert.ok((await send('beginRecording', { files: pair })).success);
        assert.ok((await send('write', { filename: pair[0], data: [[0, 2]] })).success);
        if (reason === 'finish abort') assert.ok((await send('write', { filename: pair[1], data: [[0, 3]] })).success);
        const restore = reason.endsWith('abort') ? abortMetadataWrite(pair[1]) : () => {};
        try {
            if (reason === 'first batch abort') {
                assert.equal((await send('write', { filename: pair[1], data: [[0, 3]] })).success, false);
            }
            const files = reason === 'partial finish' ? pair.slice(0, 1) : pair;
            assert.equal((await send('finishRecording', { files, interrupted: reason === 'interrupted' })).success, false);
        } finally { restore(); }
        await expectBlocked(worker(factory), pair);
    });
}
integration('timed rows span chunk boundaries without shifting selected channels or XYZ', async () => {
    const factory = new idb.IDBFactory();
    const send = worker(factory);
    const acquisition = { profile: 2, transport: 'BLE' };
    const data = Array.from({ length: 1001 }, (_, i) => [i, i + 11, i + 22]);
    const timing = data.map(([i]) => [4294967295 - i, i * 100, 3]);
    assert.ok((await send('beginRecording', { files: pair })).success);
    for (const [start, end] of [[0, 998], [998, 1001]]) {
        const reply = await send('write', { filename: pair[0], rawADC: true,
            acquisition: start ? undefined : acquisition, data: data.slice(start, end), timing: timing.slice(start, end) });
        assert.ok(reply.success, reply.error);
    }
    assert.ok((await send('write', { filename: pair[1], columns: ['X', 'Y', 'Z'],
        data: [[2, -1, 3, 4]], timing: [[0, 4294967295, 1]] })).success);
    assert.ok((await send('finishRecording', { files: pair, interrupted: false, requirePair: true })).success);
    const restart = worker(factory);
    const selectedChannels = [2, 1];
    const expected = ['Counter,Sequence,Device_us,Flags,Channel2_ADC_counts,Channel1_ADC_counts',
        ...data.map(([i, a, b]) => [i, ...timing[i], b, a].join(','))].join('\n');
    const csv = await restart('saveDataByFilename', { filename: pair[0], selectedChannels });
    assert.equal((await csv.blob.text()).split('\n')[0], expected.split('\n')[0]);
    assert.equal(await csv.blob.text(), expected);
    const zip = await JSZip.loadAsync(await (await restart('saveAsZip', { selectedChannels })).blob.arrayBuffer());
    assert.equal(await zip.file('Run/Run.csv').async('string'), expected);
    assert.equal(await zip.file('Run/Run-Accel.csv').async('string'), 'Counter,Sequence,Device_us,Flags,X,Y,Z\n2,0,4294967295,1,-1,3,4');
    assert.deepEqual(JSON.parse(await zip.file('Run/Run.json').async('string')), acquisition);
    assert.equal((await restart('saveDataByFilename', { filename: pair[0], selectedChannels: [3] })).success, false);
});
integration('timing count, shape, range and mode errors abort the batch and poison the pair', async () => {
    for (const timing of [[], [[1, 2]], [[1, 4294967296, 0]], [[1, 2, NaN]], undefined]) {
        const send = worker();
        assert.ok((await send('beginRecording', { files: pair })).success);
        const filename = pair[0];
        assert.ok((await send('write', { filename, data: [[0, 7]], timing: [[1, 2, 3]] })).success);
        const bad = await send('write', { filename, data: [[1, 8]], timing });
        assert.equal(bad.success, false);
        assert.match(bad.error, /timing/i);
        assert.equal((await send('finishRecording', { files: pair, interrupted: false })).success, false);
        await expectBlocked(send, pair);
    }
});

integration('normal exports refuse a stored timing count mismatch', async t => {
    const { send } = await legacyFixture(t, (files, chunks) => {
        files.put({ filename: 'A.csv', timed: true, totalRecords: 1, totalChunks: 1 });
        chunks.put({ filename: 'A.csv', chunkIndex: 0, data: [[0, 7]], timing: [] });
    });
    for (const action of ['saveAsZip', 'saveDataByFilename']) {
        const reply = await send(action, { filename: 'A.csv' });
        assert.equal(reply.success, false);
        assert.match(reply.error, /timing/i);
    }
});
integration('read-only recovery includes timed rows from interrupted sessions', async () => {
    const send = worker();
    assert.ok((await send('beginRecording', { files: pair })).success);
    assert.ok((await send('write', { filename: pair[0], data: [[2, 11]], timing: [[3, 4, 5]] })).success);
    const zip = await JSZip.loadAsync(await (await send('saveRecoveryZip')).blob.arrayBuffer());
    assert.equal(await zip.file('chunk-1.csv').async('string'), 'Counter,Sequence,Device_us,Flags,Value1\n2,3,4,5,11');
});
integration('fresh worker cannot silently append to a finalized capture', async () => {
    const factory = new idb.IDBFactory();
    const send = worker(factory);
    const filename = pair[0];
    assert.ok((await send('beginRecording', { files: pair })).success);
    assert.ok((await send('write', { filename, data: [[1, 11]] })).success);
    assert.ok((await send('finishRecording', { files: pair, interrupted: false })).success);
    const restart = worker(factory);
    assert.equal((await restart('write', { filename, data: [[2, 22]] })).success, false);
    assert.equal(await (await restart('saveDataByFilename', { filename })).blob.text(), 'Counter,Channel1\n1,11');
});
integration('disconnect during reservation retires empty names without a recording error', async () => {
    const send = worker();
    assert.ok((await send('beginRecording', {files: pair})).success);
    assert.ok((await send('finishRecording', {files: pair, interrupted:false, cancelEmpty:true})).success);
    assert.deepEqual((await send('listRecordings')).recordings, []);
});
integration('a declared motion stream cannot silently disappear on clean finish',async()=>{
 const send=worker();await send('beginRecording',{files:pair});
 await send('write',{filename:pair[0],data:[[1,2,3,4]]});
 assert.equal((await send('finishRecording',{files:pair,interrupted:false,requirePair:true})).success,false);
 assert.equal((await send('saveAsZip')).success,false);
});
integration('CSV and ZIP do not require a single full recording string',async()=>{
 const send=worker(),filename='Long.csv';
 const data=Array.from({length:2001},(_,i)=>[i%256,i]);
 await send('write',{filename,data});
 const join=Array.prototype.join;
 let csv,zip;
 try {
  Array.prototype.join=function(sep){if(sep==='\n' && this[0]?.startsWith?.('Counter,') && this.some(s=>s.includes('\n')))throw Error('unbounded join');return join.call(this,sep)};
  csv=await send('saveDataByFilename',{filename});zip=await send('saveAsZip');
 }finally{Array.prototype.join=join}
 assert.ok(csv.success,csv.error);assert.ok(zip.success,zip.error);
 const text=await csv.blob.text();assert.equal(text.split('\n').length,2002);
 assert.equal(await (await JSZip.loadAsync(await zip.blob.arrayBuffer())).file('Long/Long.csv').async('string'),text);
});
integration('channel picker uses stored row width, not the live device, timing fields or file name',async()=>{
 const send=worker();
 await send('write',{filename:'Wide.csv',data:[[1,1,2,3,4,5,6]],timing:[[1,2,2]]});
 await send('write',{filename:'Old.csv',data:[[1,2,3,4]]});
 await send('write',{filename:'Motion.csv',data:[[1,2,3,4]],columns:['X','Y','Z']});
 await send('beginRecording',{files:['Interrupted.csv']});
 assert.equal((await send('recordingChannels',{filename:'Wide.csv'})).channelCount,6);
 assert.equal((await send('recordingChannels',{filename:'Old.csv'})).channelCount,3);
 for(const filename of ['Motion.csv','Interrupted.csv','Missing.csv'])assert.equal((await send('recordingChannels',{filename})).success,false);
 const list=await send('listRecordings');
 assert.ok(list.recordings.find(f=>f.filename==='Motion.csv').motion);
 assert.ok(list.recordings.find(f=>f.filename==='Interrupted.csv').incomplete);
});
integration('another tab cannot delete a live reservation or clear all its data', async()=>{
 const db=new idb.IDBFactory(), owner=worker(db),other=worker(db);
 assert.ok((await owner('beginRecording',{files:pair})).success);
 assert.ok((await owner('write',{filename:pair[0],data:[[0,4]]})).success);
 assert.equal((await other('deleteFile',{filename:pair[0]})).success,false);
 assert.equal((await other('deleteAll')).success,false);
 assert.ok((await owner('finishRecording',{files:pair,interrupted:false})).success);
 assert.ok((await other('deleteFile',{filename:pair[0]})).success);
});

integration('shared capture lock blocks deletion before reservation metadata commits', async () => {
    const db = new idb.IDBFactory();
    const granted = Promise.withResolvers();
    const startReservation = Promise.withResolvers();
    let held;
    const locks = {
        async request(name, options, callback) {
            const lock = { name, mode: options.mode };
            if (lock.mode === 'shared') {
                held = lock;
                granted.resolve();
                try {
                    await startReservation.promise;
                    return await callback(lock);
                } finally { held = undefined; }
            }
            assert.equal(lock.mode, 'exclusive');
            assert.equal(options.ifAvailable, true);
            return callback(held?.name === name ? null : lock);
        },
    };
    const owner = worker(db, locks), other = worker(db, locks);
    const filename = 'Saved.csv';
    assert.ok((await other('write', { filename, data: [[0, 4]] })).success);
    const begin = owner('beginRecording', { files: pair });
    try {
        await granted.promise;
        assert.deepEqual((await other('getFileCountFromIndexedDB')).allData, [filename]);
        for (const action of ['deleteFile', 'deleteAll']) {
            const reply = await other(action, { filename });
            assert.equal(reply.success, false);
            assert.match(reply.error, /stop recording in other tabs/i);
        }
        assert.deepEqual((await other('getFileCountFromIndexedDB')).allData, [filename]);
    } finally { startReservation.resolve(); }
    assert.ok((await begin).success);
    assert.ok((await owner('write', { filename: pair[0], data: [[0, 5]] })).success);
    assert.ok((await owner('finishRecording', { files: pair, interrupted: false })).success);
    assert.ok((await other('deleteAll')).success);
});

for (const reason of ['interruption', 'failed write', 'missing required stream']) {
    integration(`without Web Locks only the owner can mark an incomplete stop deletable after ${reason}`, async () => {
        const db = new idb.IDBFactory();
        const owner = worker(db, false);
        const other = worker(db, false);
        assert.ok((await owner('beginRecording', { files: pair })).success);
        assert.ok((await owner('write', { filename: pair[0], data: [[1, 12]] })).success);
        // A replacement has no proof that the owner has stopped, even after it receives a finish.
        assert.equal((await other('finishRecording', { files: pair, interrupted: true })).success, false);
        assert.equal((await other('deleteFile', { filename: pair[0] })).success, false);
        assert.equal((await other('deleteAll')).success, false);
        if (reason === 'failed write') {
            assert.equal((await owner('write', { filename: pair[1], data: [[1, 12]], timing: [] })).success, false);
        }
        const stop = await owner('finishRecording', { files: pair,
            interrupted: reason === 'interruption', requirePair: reason === 'missing required stream' });
        assert.equal(stop.success, false);
        const renamed = await owner('renameRecording', { files: pair, base: 'Run', newBase: 'Stopped' });
        assert.ok(renamed.success, renamed.error);
        const restart = worker(db, false);
        await expectBlocked(restart, renamed.renamed);
        assert.equal((await restart('renameRecording', { files: renamed.renamed, base: 'Stopped', newBase: 'Other' })).success, false);
        assert.ok((await restart('saveRecoveryZip')).success);
        assert.ok((await restart('deleteFile', { filename: renamed.renamed[0] })).success);
        assert.ok((await restart('deleteAll')).success);
        assert.deepEqual((await restart('getFileCountFromIndexedDB')).allData, []);
    });
}
integration('a failed reservation cannot rename the original recording',async()=>{
 const db=new idb.IDBFactory(),owner=worker(db),other=worker(db);
 await owner('write',{filename:pair[0],data:[[0,4]]});
 assert.equal((await other('beginRecording',{files:pair})).success,false);
 await other('finishRecording',{files:pair,interrupted:true});
 assert.equal((await other('renameRecording',{files:pair,base:'Run',newBase:'Unrelated'})).success,false);
 assert.deepEqual((await owner('getFileCountFromIndexedDB')).allData,[pair[0]]);
});
integration('delayed rename cannot move a replacement recording from another tab',async()=>{
 const db=new idb.IDBFactory(),a=worker(db),b=worker(db),filename=pair[0],files=[filename];
 for(const send of [a,b]){
   if(send===b)assert.ok((await b('deleteFile',{filename})).success);
   assert.ok((await send('beginRecording',{files})).success);
   assert.ok((await send('write',{filename,data:[[0,send===b?99:1]]})).success);
   assert.ok((await send('finishRecording',{files,interrupted:false})).success);
 }
 assert.equal((await a('renameRecording',{files,base:'Run',newBase:'Stale'})).success,false);
 assert.equal(await (await b('saveDataByFilename',{filename})).blob.text(),'Counter,Channel1\n0,99');
});
