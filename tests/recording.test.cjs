// node --test tests/recording.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

const noop = () => {};
class Filter {
    process(value) { return value; }
    setbits() {}
    setSamplingRate() {}
}

// Expose the real packet and UI handlers without rendering the JSX. Keep ref
// identity across renders so an old transport callback sees a new UI session.
function mount(datastream = noop, accept = true, onPauseChange = noop) {
    const source = readFileSync('src/components/Connection.tsx', 'utf8');
    const body = source.slice(0, source.indexOf('    const viewControls =')).replaceAll('import.meta.url', "'https://localhost/'");
    const { outputText } = ts.transpileModule(body + `
        return { handleRecord, processSample, handleIMUNotification, disconnect, readData,
            imuCharRef, bleRef, readerRef, isDeviceConnectedRef, endTimeRef,
            maxCanvasElementCountRef, deviceConfigRef, notchFiltersRef, onehighRef, EXGFiltersRef,
            togglePause, isRecordingRef, recordingNameRef, workerRef, downloadRecording };
    }; export default Connection;`, {
        fileName: 'Connection.tsx',
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const refs = [], messages = [], errors = [], downloads = [];
    let index;
    const hooks = {
        useRef: current => refs[index++] ??= { current }, useCallback: fn => fn,
        useState: value => [value, noop], useReducer: () => [0, noop], useDeferredValue: value => value, memo: component => component, useEffect: noop,
    };
    const mocks = { ...hooks, default: hooks, Notch: Filter, EXGFilter: Filter, HighPassFilter: Filter,
        useTheme: () => ({}), useRouter: noop, toast: { success: noop, message: noop, warning: noop, error: e => errors.push(e) },
        canPlot: () => true, // WebGL available (not in this fake DOM)
        saveAs: (...args) => downloads.push(args) };
    class Worker {
        postMessage(msg) {
            messages.push(structuredClone(msg));
            if (accept && msg.action === 'beginRecording') this.onmessage({data:{requestId:msg.requestId}});
        }
        addEventListener() {}
    }
    const mod = {};
    new Function('exports', 'require', 'Worker', outputText)(mod,
        id => id === './plotTiming' ? require('./plotTiming.cjs') : mocks, Worker);
    function render() {
        index = 0;
        return mod.default(new Proxy({ selectedChannels: [1], selectedChannel: 1, datastream, onPauseChange }, { get: (obj, k) => obj[k] ?? noop }));
    }
    const ui = render();
    ui.deviceConfigRef.current = { sampleLength: 3, maxChannels: 1 };
    for (const ref of [ui.notchFiltersRef, ui.onehighRef, ui.EXGFiltersRef]) ref.current = [new Filter()];
    return { ui, render, messages, errors, downloads };
}

const packet = (...bytes) => new DataView(Uint8Array.from(bytes).buffer);
test('disconnect while reserving cannot start recording on a later connection', async () => {
    const {ui,messages}=mount(noop,false);
    ui.bleRef.current={close:async()=>{}};
    const start=ui.handleRecord();
    await ui.handleRecord(); // repeated click while pending
    await ui.disconnect();
    ui.workerRef.current.onmessage({data:{requestId:messages[0].requestId}});
    await start;
    assert.equal(ui.isRecordingRef.current,false);
    assert.deepEqual(messages.map(m=>m.action),['beginRecording','finishRecording']);
    assert.equal(messages[1].cancelEmpty,true);
});
test('a delayed reservation blocks Pause and leaves Stop usable after confirmation', async () => {
    const pauses = [];
    const {ui, render, messages} = mount(noop, false, value => pauses.push(value));
    const start = ui.handleRecord();
    render().togglePause();
    ui.workerRef.current.onmessage({data:{requestId:messages[0].requestId}});
    await start;
    assert.equal(ui.isRecordingRef.current, true);
    render().togglePause();
    assert.deepEqual(pauses, []);
    await render().handleRecord();
    assert.equal(ui.isRecordingRef.current, false);
    assert.equal(messages.at(-1).action, 'finishRecording');
});

test('rejected reservation never starts or flushes a nonexistent recording', async () => {
    const { ui, messages, errors } = mount(noop, false);
    const start = ui.handleRecord();
    ui.processSample(packet(1, 0, 4));
    const pending = ui.isRecordingRef.current;
    ui.workerRef.current.onmessage({data:{requestId:messages[0].requestId,error:'Name collision'}});
    await start;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(messages.map(m=>m.action),['beginRecording']);
    assert.equal(pending, false);
    assert.equal(ui.isRecordingRef.current,false);
    assert.equal(errors.length,1);
    assert.match(errors[0],/Name collision/);
});
const writes = messages => messages.filter(m => m.action === 'write');

async function recordSerial(chunks, draw) {
    const { ui, messages } = mount(draw);
    ui.maxCanvasElementCountRef.current = 1;
    ui.isDeviceConnectedRef.current = true;
    ui.readerRef.current = { read: () => chunks.length ? { value: chunks.shift() } : { done: true } };
    await ui.handleRecord();
    await ui.readData();
    return writes(messages).flatMap(m => m.data);
}

test('serial retains a split sync byte after noise and recovers complete rows in order', async () => {
    const bytes = [0, 0, 0, 0, 0, 0xc7, 0x7c, 255, 0xc7, 0x7c, 1, 0xc7, 0x7c, 0, 0, 6, 1];
    const rows = await recordSerial([bytes.slice(0, 6), bytes.slice(6, 14), bytes.slice(14)]);
    assert.deepEqual(rows, [[255, 0xc77c], [0, 6]]);
});

test('large serial reads preserve every counter, value and partial tail across writes', async () => {
    const expected = Array.from({ length: 25003 }, (_, i) => [i % 256, (i * 41) % 65536]);
    const bytes = expected.flatMap(([counter, v]) => [0xc7, 0x7c, counter, v >> 8, v & 255, 1]);
    assert.deepEqual(await recordSerial([bytes.slice(0, -2), bytes.slice(-2)]), expected);
});

test('a failed display callback cannot terminate serial capture or skip BLE rows', async () => {
    const fail = () => { throw Error('display unavailable'); };
    const expected = [[1, 9], [2, 8]];
    const rows = await recordSerial([[0xc7, 0x7c, 1, 0, 9, 1, 0xc7, 0x7c, 2, 0, 8, 1]], fail);
    assert.deepEqual(rows, expected);
    const { ui, messages } = mount(fail);
    await ui.handleRecord();
    for (const [counter, value] of expected) ui.processSample(packet(counter, 0, value));
    await ui.handleRecord();
    assert.deepEqual(writes(messages).flatMap(m => m.data), expected);
});

test('overlapping downloads keep their own filename and surface failed writes', async () => {
    const { ui, messages, errors, downloads } = mount();
    await ui.handleRecord();
    ui.processSample(packet(1, 0, 4));
    await ui.handleRecord();
    ui.downloadRecording('A.csv');
    ui.downloadRecording('B.csv');
    const worker = ui.workerRef.current;
    for (const { action, filename, requestId } of messages) {
        worker.onmessage({ data: { requestId, action, filename, allData: [],
            error: action === 'write' ? 'Quota exceeded' : undefined,
            blob: action === 'saveDataByFilename' ? `data:${filename}` : undefined } });
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(downloads, [['data:A.csv', 'A.csv'], ['data:B.csv', 'B.csv']]);
    assert.match(errors.join(' '), /Quota exceeded/);
});

test('BLE: 520 then 480 rows in rapid succession survive rerenders without mixing', async () => {
    const { ui, render, messages } = mount();
    for (const [length, tag] of [[520, 1], [480, 2]]) {
        await render().handleRecord();
        for (let i = 0; i < length; i++) ui.processSample(packet(i + (tag - 1) * 520, 0, tag));
        await render().handleRecord();
    }
    const batches = writes(messages);
    assert.deepEqual(batches.map(m => m.data.length), [500, 20, 480]);
    assert.equal(batches[0].filename, batches[1].filename);
    assert.notEqual(batches[1].filename, batches[2].filename);
    assert.deepEqual(batches.flatMap(m => m.data), [520, 480].flatMap((n, i) =>
        Array.from({ length: n }, (_, j) => [(j + i * 520) % 256, i + 1])));
});

test('time limit closes immediately even when React defers state updates', async () => {
    const { ui, messages } = mount();
    await ui.handleRecord();
    ui.endTimeRef.current = 0;
    ui.processSample(packet(0, 0, 8));
    ui.processSample(packet(1, 0, 9));
    assert.deepEqual(writes(messages).map(m => m.data), [[[0, 8]]]);
});

test('BLE drop flushes both files exactly once before rename', async () => {
    const { ui, render, messages } = mount();
    ui.imuCharRef.current = {};
    let closed = false;
    ui.bleRef.current = { close: async () => { closed = true; } };
    await ui.handleRecord();
    ui.recordingNameRef.current = 'Arm test';
    ui.processSample(packet(0, 0, 7));
    ui.handleIMUNotification({ target: { value: packet(1, 255, 255, 0, 2, 0, 3) } });
    await render().disconnect();
    assert.equal(closed, true);
    assert.deepEqual(writes(messages).map(m => m.data), [[[0, 7]], [[1, -1, 2, 3]]]);
    assert.ok(messages.find(m=>m.action==='finishRecording')?.interrupted);
    const rename = messages.find(m => m.action === 'renameRecording');
    assert.deepEqual(rename.files, writes(messages).map(m => m.filename));
    assert.match(rename.newBase, /^Arm_test-/);
    assert.ok(messages.indexOf(rename) > messages.indexOf(writes(messages)[1]));
});

test('serial EOF saves a single row and the next session starts empty', async () => {
    const { ui, render, messages } = mount();
    for (const sample of [5, 6]) {
        ui.maxCanvasElementCountRef.current = 1;
        ui.isDeviceConnectedRef.current = true;
        const input = [{ value: [0xc7, 0x7c, sample, 0, sample, 1] }, { done: true }];
        ui.readerRef.current = { read: () => input.shift() };
        await render().handleRecord();
        await ui.readData();
    }
    assert.deepEqual(writes(messages).map(m => m.data), [[[5, 5]], [[6, 6]]]);
});

test('only explicitly chosen recorded channels are projected, independently of the live plot', async () => {
    const { ui, messages } = mount();
    ui.downloadRecording('Wide.csv');
    ui.downloadRecording();
    ui.downloadRecording('Wide.csv', 'selection', [2,5]);
    assert.deepEqual(messages.map(m => m.selectedChannels), [undefined, undefined, [2,5]]);
});

test('recovery requests a distinct, clearly named download', async () => {
    const { ui, messages, downloads } = mount();
    const pending = ui.downloadRecording(undefined, 'recovery');
    assert.equal(messages[0].action, 'saveRecoveryZip');
    ui.workerRef.current.onmessage({ data: { requestId: messages[0].requestId, blob: 'archive' } });
    await pending;
    assert.deepEqual(downloads, [['archive', 'ChordsWeb-RECOVERY-incomplete.zip']]);
});
test('a reserved legacy XYZ partner must be present even without an INFO profile',async()=>{
 const {ui,messages}=mount();ui.imuCharRef.current={};await ui.handleRecord();
 ui.processSample(packet(1,0,1));await ui.handleRecord();
 assert.equal(messages.find(m=>m.action==='finishRecording').requirePair,true);
});
