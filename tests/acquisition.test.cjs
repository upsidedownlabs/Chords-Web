const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

// Run the actual handlers and filters against a controlled transport clock.
function mount(storage = new Map(), connected = false, onError = assert.fail) {
    const compile = source => ts.transpileModule(source, { fileName: 'Connection.tsx', compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const source = readFileSync('src/components/Connection.tsx', 'utf8');
    const body = source.slice(0, source.indexOf('    const viewControls =')).replaceAll('import.meta.url', "'https://localhost/'");
    const code = compile(body + `return { switchToView, connectBLE, connectToDevice, disconnect, DATA_CHAR_UUID, handleRecord,
        samplingrateref, readerRef, readData, isDeviceConnectedRef, maxCanvasElementCountRef,
        detectedBitsRef, mountedRef }; }; export default Connection;`);
    const noop = () => {};
    let state = 0;
    const hooks = { useState: v => [state++ === 0 ? connected : v, noop], useRef: current => ({ current }), useEffect: noop,
        useCallback: fn => fn, useReducer: () => [0, noop], useDeferredValue: value => value, memo: component => component };
    const mocks = { ...hooks, default: hooks, useTheme: () => ({}), useRouter: noop, jsx: noop, jsxs: noop,
        toast: { message: noop, error: onError, success: noop },
        canPlot: () => true }; // WebGL available (it isn't in this fake DOM)
    const modules = {};
    for (const name of ['bandInfo.ts', 'bleRate.ts', 'bleNotifications.ts', 'boards.ts']) {
        const mod = modules['./' + name.split('.')[0]] = {};
        new Function('exports', 'localStorage', compile(readFileSync('src/components/' + name, 'utf8')))(mod, {
            getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v),
        });
    }
    // The built-in filters are designed by the Butterworth module; load both for real.
    for (const name of ['butterworth', 'builtInFilters']) {
        const mod = modules['@/lib/' + name] = {};
        new Function('exports', 'require', compile(readFileSync(`src/lib/${name}.ts`, 'utf8')))(mod, id => modules[id]);
    }
    class Characteristic extends EventTarget {
        async startNotifications() {}
        async stopNotifications() {}
        async writeValue() {}
    }
    const data = new Characteristic();
    const gatt = { connected: true, connect() { return this; }, disconnect: noop,
        getPrimaryService() { return this; },
        getCharacteristic(id) { if (id === modules['./bandInfo'].INFO_UUID) throw new DOMException('legacy', 'NotFoundError'); return id === ui.DATA_CHAR_UUID ? data : new Characteristic(); } };
    const nav = { serial: { getPorts: () => [] }, wakeLock: { request: noop }, bluetooth: { requestDevice: () => ({ id: 'A', name: 'NPG', gatt }) } };
    const selections = [], rows = [], saved = [], rates = [], fft = [], mod = {};
    const clock = { time: 0, now() { return this.time; } };
    class Worker {
        addEventListener() {}
        postMessage(msg) {
            if (msg.action === 'beginRecording') this.onmessage({data:{requestId:msg.requestId}});
            if (msg.action === 'write') saved.push(...msg.data);
        }
    }
    new Function('exports', 'require', 'navigator', 'Worker', 'setInterval', 'performance', 'localStorage', 'setTimeout', 'console', code)(mod,
        id => modules[id] ?? mocks, nav, Worker, noop, clock, {
            getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v),
        }, (fn, delay) => { if (delay <= 2000) fn(); }, { log: noop, warn: noop });
    const ui = mod.default(new Proxy({ selectedChannels: [1], setSelectedChannels: x => selections.push(x), FFT: v => fft.push(v), datastream: row => rows.push(row),
        setCurrentSamplingRate: r => rates.push(r) }, { get: (obj, k) => obj[k] ?? noop }));
    ui.mountedRef.current = true;
    let counter = 0;
    function emit(skip = 0) {
        clock.time += 20 + skip * 2;
        counter += skip;
        data.value = new DataView(new ArrayBuffer(70));
        for (let i = 0; i < 10; i++) {
            data.value.setUint8(7 * i, counter++);
            data.value.setInt16(7 * i + 1, 1234);
        }
        data.dispatchEvent(new Event('characteristicvaluechanged'));
    }
    return { ui, clock, emit, rates, rows, saved, fft, selections };
}

test('startup recording stays raw through lock while live filters start on confirmation', async () => {
    const { ui, emit, rows, saved, rates } = mount();
    await ui.connectBLE();
    await ui.handleRecord();
    for (let i = 0; i < 50; i++) emit();
    assert.deepEqual(rates, [125, 500]);
    // Centred on mid-scale: 12-bit counts map to -1…1 before lock.
    assert.ok(rows.every(row => row[1] === (1234 - 2048) / 2048), '12-bit samples must fit the WebGL axis before lock');
    for (let i = 0; i < 200; i++) emit();
    await ui.handleRecord();
    assert.equal(ui.samplingrateref.current, 500);
    assert.notEqual(rows.at(-1)[1], 1234);
    assert.equal(saved.length, 2500);
    assert.ok(saved.every(row => row[1] === 1234));
    await ui.handleRecord();
    emit();
    await ui.handleRecord();
    assert.deepEqual(saved.slice(2500), rows.slice(2500));
    await ui.disconnect();
});
test('old throughput cache is ignored; missing alternate notifications never seed a reconnect', async () => {
    const storage = new Map([['chords:ble-rate:A', '250']]);
    const { ui, emit, rates } = mount(storage);
    await ui.connectBLE();
    assert.deepEqual(rates, [125]);
    for (let i = 0; i < 110; i++) emit(10);
    assert.deepEqual(rates, [125, 500]);
    assert.equal(ui.samplingrateref.current, 0);
    await ui.disconnect();
    const next = mount(storage);
    await next.ui.connectBLE();
    assert.deepEqual(next.rates, [125]);
    for (let i = 0; i < 220; i++) next.emit();
    assert.equal(next.ui.samplingrateref.current, 500);
    await next.ui.disconnect();
    const cached = mount(storage);
    await cached.ui.connectBLE();
    assert.deepEqual(cached.rates, [500]);
    assert.equal(cached.ui.samplingrateref.current, 0);
    await cached.ui.disconnect();
});
test('serial watchdog follows a sustained change but not a later 50% loss', async () => {
    const { ui, clock, rates, rows } = mount();
    ui.samplingrateref.current = 250;
    ui.detectedBitsRef.current = 12;
    ui.maxCanvasElementCountRef.current = 1;
    ui.isDeviceConnectedRef.current = true;
    let counter = 0;
    ui.readerRef.current = { read() {
        if (clock.time >= 16000) return { done: true };
        const gap = clock.time >= 8000;
        clock.time += gap ? 40 : 20;
        if (gap) counter += 10;
        const value = [];
        for (let i = 0; i < 10; i++) value.push(0xc7, 0x7c, counter++ % 256, 0, 123, 1);
        return { value };
    } };
    await ui.readData();
    assert.equal(rows.length, 6000);
    assert.deepEqual(rates, [500]);
});
test('serial saves the actual VID/PID and keeps shared bridge profiles separate', async () => {
    const info = { usbVendorId: 0x303a, usbProductId: 4097 };
    const storage = new Map();
    for (const [name, rate] of [['ESP32-S3', 250], ['NPG-LITE-6CH', 500]]) {
        const { ui, rates } = mount(storage);
        const commands = [];
        let first = true;
        const reader = { read() {
            if (!first) return new Promise(() => {});
            first = false;
            return { value: new TextEncoder().encode(name + '\n') };
        } };
        await ui.connectToDevice({ getInfo: () => info, open: async () => {},
            readable: { getReader: () => reader },
            writable: { getWriter: () => ({ write: async bytes => commands.push(new TextDecoder().decode(bytes)) }) } });
        assert.deepEqual(commands, ['WHORU\n', 'START\n']);
        assert.deepEqual(rates, [rate]);
        const devices = JSON.parse(storage.get('savedDevices'));
        assert.ok(devices.some(d => d.deviceName === name && d.usbVendorId === info.usbVendorId && d.usbProductId === info.usbProductId), 'missing VID/PID');
    }
});
test('an unrecognized legacy response never starts a stream with stale settings', async () => {
    const { ui, rates } = mount();
    const commands = [];
    let closed = false;
    const reader = { read: () => ({ done: true }), cancel: async () => {}, releaseLock() {} };
    await ui.connectToDevice({ getInfo: () => ({ usbVendorId: 1, usbProductId: 1 }), open: async () => {},
        close: async () => { closed = true; }, readable: { getReader: () => reader },
        writable: { getWriter: () => ({ releaseLock() {}, write: async bytes => commands.push(new TextDecoder().decode(bytes)) }) } });
    assert.deepEqual(commands, ['WHORU\n']);
    assert.equal(closed, true);
    assert.deepEqual(rates, []);
});
test('analysis views cannot consume a provisional display rate', () => {
    const { ui, fft } = mount(new Map(), true);
    ui.switchToView('fft');
    assert.deepEqual(fft, []);
    ui.samplingrateref.current = 125; // Actual 125 SPS is valid once confirmed.
    ui.switchToView('fft');
    assert.deepEqual(fft, [true]);
});
test('after WHORU upgrade a single matching PID preference, once, without overriding a full identity',async()=>{
 const info={usbVendorId:0x303a,usbProductId:4097};
 for(const known of [false,true]){
    const old={deviceName:'NPG-LITE-6CH',usbProductId:4097,selectedChannels:[2,4,9]};
    const store=new Map([['savedDevices',JSON.stringify(known?[old,{...old,...info,selectedChannels:[3]}]:[old])]]);
    const {ui,selections}=mount(store); let first=true;
    await ui.connectToDevice({getInfo:()=>info,open:async()=>{},readable:{getReader:()=>({read(){if(!first)return new Promise(()=>{});first=false;return {value:new TextEncoder().encode('NPG-LITE-6CH\n')}}})},writable:{getWriter:()=>({write:async()=>{}})}});
    assert.deepEqual(selections,[known?[3]:[2,4]]);
    assert.equal(JSON.parse(store.get('savedDevices')).filter(d=>d.usbVendorId===info.usbVendorId).length,1);
 }
});
test('a port opened without a readable stream is closed on setup failure',async()=>{
 const errors=[];const {ui}=mount(new Map(),false,e=>errors.push(e));let closed=0;
 await ui.connectToDevice({getInfo:()=>({}),open:async()=>{},close:async()=>{closed++}});
 assert.deepEqual(errors,['Failed to connect to device.']);
 assert.equal(closed,1);
});
test('missing serial writer releases the reader before closing the port',async()=>{
 const events=[];const {ui}=mount(new Map(),false,e=>events.push(e));
 await ui.connectToDevice({getInfo:()=>({}),open:async()=>{},readable:{getReader:()=>({cancel:async()=>events.push('cancel'),releaseLock:()=>events.push('release')})},close:async()=>events.push('close')});
 assert.deepEqual(events,['cancel','release','close','Failed to connect to device.']);
});
