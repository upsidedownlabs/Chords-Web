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
function mount() {
    const source = readFileSync('src/components/Connection.tsx', 'utf8');
    const body = source.slice(0, source.indexOf('    const viewControls =')).replaceAll('import.meta.url', "'https://localhost/'");
    const { outputText } = ts.transpileModule(body + `
        return { handleRecord, processSample, handleIMUNotification, disconnect, readData,
            imuCharRef, bleRef, readerRef, isDeviceConnectedRef, endTimeRef,
            maxCanvasElementCountRef, deviceConfigRef, notchFiltersRef, onehighRef, EXGFiltersRef,
            recordingNameRef, workerRef, downloadRecording };
    }; export default Connection;`, {
        fileName: 'Connection.tsx',
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const refs = [], messages = [], errors = [], downloads = [];
    let index;
    const hooks = {
        useRef: current => refs[index++] ??= { current }, useCallback: fn => fn,
        useState: value => [value, noop], useReducer: () => [0, noop], useEffect: noop,
    };
    const mocks = { ...hooks, default: hooks, Notch: Filter, EXGFilter: Filter, HighPassFilter: Filter,
        useTheme: () => ({}), useRouter: noop, toast: { success: noop, message: noop, warning: noop, error: e => errors.push(e) },
        saveAs: (...args) => downloads.push(args) };
    class Worker {
        postMessage(msg) { messages.push(structuredClone(msg)); }
        addEventListener() {}
    }
    const mod = {};
    new Function('exports', 'require', 'Worker', outputText)(mod,
        id => id === './plotTiming' ? require('../src/components/plotTiming.ts') : mocks, Worker);
    function render() {
        index = 0;
        return mod.default(new Proxy({ selectedChannels: [1] }, { get: (obj, k) => obj[k] ?? noop }));
    }
    const ui = render();
    ui.deviceConfigRef.current = { sampleLength: 3, maxChannels: 1 };
    for (const ref of [ui.notchFiltersRef, ui.onehighRef, ui.EXGFiltersRef]) ref.current = [new Filter()];
    return { ui, render, messages, errors, downloads };
}

const packet = (...bytes) => new DataView(Uint8Array.from(bytes).buffer);
const writes = messages => messages.filter(m => m.action === 'write');

test('overlapping downloads keep their own filename and surface failed writes', async () => {
    const { ui, messages, errors, downloads } = mount();
    ui.handleRecord();
    ui.processSample(packet(1, 0, 4));
    ui.handleRecord();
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

test('BLE: 520 then 480 rows in rapid succession survive rerenders without mixing', () => {
    const { ui, render, messages } = mount();
    for (const [length, tag] of [[520, 1], [480, 2]]) {
        render().handleRecord();
        for (let i = 0; i < length; i++) ui.processSample(packet(i + (tag - 1) * 520, 0, tag));
        render().handleRecord();
    }
    const batches = writes(messages);
    assert.deepEqual(batches.map(m => m.data.length), [500, 20, 480]);
    assert.equal(batches[0].filename, batches[1].filename);
    assert.notEqual(batches[1].filename, batches[2].filename);
    assert.deepEqual(batches.flatMap(m => m.data), [520, 480].flatMap((n, i) =>
        Array.from({ length: n }, (_, j) => [(j + i * 520) % 256, i + 1])));
});

test('time limit closes immediately even when React defers state updates', () => {
    const { ui, messages } = mount();
    ui.handleRecord();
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
    ui.handleRecord();
    ui.recordingNameRef.current = 'Arm test';
    ui.processSample(packet(0, 0, 7));
    ui.handleIMUNotification({ target: { value: packet(1, 255, 255, 0, 2, 0, 3) } });
    await render().disconnect();
    assert.equal(closed, true);
    assert.deepEqual(writes(messages).map(m => m.data), [[[0, 7]], [[1, -1, 2, 3]]]);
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
        render().handleRecord();
        await ui.readData();
    }
    assert.deepEqual(writes(messages).map(m => m.data), [[[5, 5]], [[6, 6]]]);
});
