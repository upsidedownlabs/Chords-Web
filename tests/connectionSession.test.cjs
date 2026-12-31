const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

const noop = () => {};
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
class Filter { process(x) { return x; } setbits() {} setSamplingRate() {} }
class Characteristic extends EventTarget {
    async writeValue() {}
    async startNotifications() {}
    async stopNotifications() {}
}

// Exercise the component handlers without rendering the page or opening a device picker.
function mount(storage = new Map(), { serial, scheduleTimeout = setTimeout } = {}) {
    const source = readFileSync('src/components/Connection.tsx', 'utf8');
    const body = source.slice(0, source.indexOf('    const viewControls =')).replaceAll('import.meta.url', "'https://localhost/'");
    const compile = code => ts.transpileModule(code, { fileName: 'Connection.tsx', compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const info = {};
    new Function('exports', compile(readFileSync('src/components/bandInfo.ts', 'utf8')))(info);
    const ble = {};
    new Function('exports', compile(readFileSync('src/components/bleNotifications.ts', 'utf8')))(ble);
    const clock = { time: 0, now() { return this.time; } };
    const rates = [], pending = [], errors = [], rows = [], timers = [];
    const rate = {};
    new Function('exports', 'localStorage', compile(readFileSync('src/components/bleRate.ts', 'utf8')))(rate, {
        getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    });
    const effects = [];
    const states = [];
    let stateIndex = 0;
    const useState = initial => {
        const index = stateIndex++;
        if (index === states.length) states.push(initial);
        return [states[index], value => {
            states[index] = typeof value === 'function' ? value(states[index]) : value;
        }];
    };
    const hooks = { useState, useRef: current => ({ current }),
        useCallback: fn => fn, useEffect: fn => effects.push(fn), useReducer: () => [0, noop], useDeferredValue: value => value, memo: component => component };
    const mocks = { ...hooks, default: hooks, useTheme: () => ({}), useRouter: noop,
        Notch: Filter, EXGFilter: Filter, HighPassFilter: Filter, jsx: noop, jsxs: noop,
        toast: { message: noop, error: e => errors.push(e) },
        canPlot: () => true }; // WebGL available (it isn't in this fake DOM)
    const data = new Characteristic();
    let counter = 0;
    function emit(n = 10) {
        data.value = new DataView(new ArrayBuffer(n * 7));
        for (let i = 0; i < n; i++) data.value.setUint8(7 * i, counter++);
        data.dispatchEvent(new Event('characteristicvaluechanged'));
    }
    const server = {
        connected: false, connects: 0,
        async connect() { this.connects++; this.connected = true; return this; },
        disconnect() { this.connected = false; },
        async getPrimaryService() { return this; },
        async getCharacteristic(uuid) {
            if (uuid === info.SESSION_UUID) throw new DOMException('v0.1','NotFoundError');
            if (uuid === info.INFO_UUID) {
                if (!device.info) throw new DOMException('legacy', 'NotFoundError');
                return { readValue: async () => new DataView(Uint8Array.from(Buffer.from(device.info, 'hex')).buffer) };
            }
            if (device.lite && uuid === ui.IMU_CHAR_UUID) throw new DOMException('no IMU', 'NotFoundError');
            if (uuid === ui.DATA_CHAR_UUID) return data;
            if (uuid === ui.CONTROL_CHAR_UUID) return { writeValue: () => emit() };
            return new Characteristic();
        },
    };
    const device = Object.assign(new EventTarget(), { id: 'test-id', name: 'NPG', gatt: server });
    const bluetooth = { picks: 0, async requestDevice() { this.picks++; return device; } };
    const mod = {};
    const code = compile(body + `return { isBand, interruption, streamWarning, handlecustomTimeInputSet, connectBLE, disconnect, reconnectAfterFlash, isLoading, isfftLoading, bleRef, IMU_CHAR_UUID, DATA_CHAR_UUID, CONTROL_CHAR_UUID, formatPortInfo,
        appliedEXGFiltersRef, appliedHPFiltersRef, appliedFiltersRef, removeHPFFromAllChannels,
        readData, readerRef, isDeviceConnectedRef, maxCanvasElementCountRef }; }; export default Connection;`);
    const nav = { bluetooth, serial };
    new Function('exports', 'require', 'navigator', 'Worker', 'setInterval', 'performance', 'setTimeout', code)(mod,
        id => id === './bandInfo' ? info : id === './bleNotifications' ? ble : id === './bleRate' ? rate : mocks, nav,
        class { postMessage() {} addEventListener() {} }, fn => { timers.push(fn); }, clock, scheduleTimeout);
    const resets = [], panels = [], sweeps = [];
    const render = () => { stateIndex = 0; effects.length = 0; return mod.default(new Proxy({ selectedChannels: [1], datastream: row => rows.push(row),
        Accel: enabled => panels.push(enabled), setSweepPending: value => sweeps.push(value),
        resetPendingPlot: () => resets.push(rows.length),
        setCurrentSamplingRate: r => rates.push(r), setRatePending: v => pending.push(v) }, { get: (obj, k) => obj[k] ?? noop })); };
    const ui = render();
    const unmount = effects.find(fn => fn.toString().includes('mountedRef.current = true'))();
    const loading = () => {
        const { isLoading, isfftLoading } = render();
        return { serial: isLoading, ble: isfftLoading };
    };
    return { ui, render, bluetooth, server, device, unmount, clock, emit, rates, pending, errors, rows, timers, nav, loading, resets, panels, sweeps };
}

test('Band INFO overrides name and cached rate before START, and resists throughput changes', async () => {
    const { ui, device, pending, rates, clock, emit } = mount();
    device.info = '4348010102000100f40164000c020700070091ca';
    device.name = 'NPG-6CH';
    await ui.connectBLE();
    assert.equal(ui.maxCanvasElementCountRef.current, 3);
    assert.deepEqual(rates,[500]);
    assert.deepEqual(pending,[false]);
    for(let i=1;i<=200;i++){clock.time=i*40;emit(10);}
    assert.deepEqual(rates,[500]);
    await ui.disconnect();
});

test('invalid Band descriptor closes GATT before START', async () => {
    const { ui, device, server, rows, errors } = mount();
    device.info='0000';
    await ui.connectBLE();
    assert.equal(server.connected,false);
    assert.equal(rows.length,0);
    assert.equal(errors.length,1);
});

test('pending display rows are cleared before the first notification and after disconnect', async () => {
    const { ui, resets, rows } = mount();
    await ui.connectBLE();
    assert.ok(rows.length > 0);
    assert.deepEqual(resets, [0]);
    await ui.disconnect();
    assert.deepEqual(resets, [0, rows.length]);
});

test('loss before GATT connect resolves releases setup and retires the pending attempt', async () => {
    const {ui,device,server,bluetooth,loading}=mount();
    const pending=deferred(), started=deferred();
    const connect=server.connect;
    server.connect=()=>{started.resolve();return pending.promise;};
    const setup=ui.connectBLE();await started.promise;
    device.dispatchEvent(new Event('gattserverdisconnected'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(loading().ble,false);
    server.connect=connect;
    await ui.connectBLE();pending.resolve(server);await setup;
    assert.equal(bluetooth.picks,2);assert.equal(server.connected,true);
    await ui.disconnect();
});

test('a hung legacy START has a deadline even without a disconnect event', async () => {
    const {ui,server,bluetooth,loading}=mount();
    const lookup=server.getCharacteristic.bind(server);
    server.getCharacteristic=uuid=>uuid===ui.CONTROL_CHAR_UUID ? {writeValue:()=>new Promise(()=>{})} : lookup(uuid);
    await ui.connectBLE();
    assert.equal(loading().ble,false);
    assert.equal(server.connected,false);
    server.getCharacteristic=lookup;
    await ui.connectBLE();assert.equal(bluetooth.picks,2);
    await ui.disconnect();
});

test('power loss while legacy START hangs releases the picker and ignores the late write', async () => {
    const {ui,server,device,bluetooth,loading}=mount();
    const write=deferred(), pending=deferred();
    const lookup=server.getCharacteristic.bind(server);
    server.getCharacteristic=uuid=>uuid===ui.CONTROL_CHAR_UUID ? {writeValue(){pending.resolve();return write.promise;}} : lookup(uuid);
    const setup=ui.connectBLE();
    await pending.promise;
    server.connected=false;
    device.dispatchEvent(new Event('gattserverdisconnected'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(loading().ble,false);
    server.getCharacteristic=lookup;
    await ui.connectBLE();
    write.resolve(); await setup;
    assert.equal(bluetooth.picks,2);
    assert.equal(server.connected,true);
    await ui.disconnect();
});

test('power-off during streaming releases the device without a watchdog tick',async()=>{
    const {ui,server,device,bluetooth,render}=mount();
    device.info='4348010102000100f40164000c020700070091ca';
    await ui.connectBLE(); server.connected=false;
    device.dispatchEvent(new Event('gattserverdisconnected'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.bleRef.current,null);
    assert.match(render().interruption,/missing data/);
    await ui.connectBLE();assert.equal(bluetooth.picks,2);
    await ui.disconnect();
});

test('known legacy Lite and Band start at nominal rate and revalidate modified firmware',async()=>{
    for(const name of ['NPG-Lite-3CH:AB:CD','NPG-Lite-Band-3CH:AB:CD']) {
        const {ui,device,rates,pending,emit,clock,panels,sweeps}=mount();device.name=name;
        await ui.connectBLE();
        assert.deepEqual(rates,[500]);assert.equal(pending.at(-1),true);
        assert.equal(panels.at(-1),name.includes('Band'));
        assert.equal(sweeps.at(-1),false,'known rate wraps before DSP confirmation');
        for(let i=1;i<=420;i++){clock.time=i*10;emit();}
        assert.equal(rates.at(-1),1000);assert.equal(pending.at(-1),false);
        await ui.disconnect();
    }
});

test('a confirmed GATT disconnect does not wait for the silence timeout', async () => {
    const { ui, server, timers } = mount();
    await ui.connectBLE();
    server.connected = false;
    timers[0]();
    assert.equal(ui.bleRef.current, null);
    await ui.disconnect();
});

test('a pending stop blocks reconnect to the same server and double clicks open one picker', async () => {
    const { ui, bluetooth, server } = mount();
    const stop = deferred();
    await ui.connectBLE();
    const extra = new Characteristic();
    extra.stopNotifications = () => stop.promise;
    await ui.bleRef.current.subscribe(extra, noop);
    const closing = ui.disconnect();
    await ui.connectBLE();
    assert.equal(bluetooth.picks, 1);
    stop.resolve();
    await closing;
    assert.equal(server.connected, false);
    await Promise.all([ui.connectBLE(), ui.connectBLE()]);
    assert.equal(server.connects, 2);
    assert.equal(server.connected, true);
    await ui.disconnect();
});

test('unmount during GATT connect closes the late server and rejects stale reconnect clicks', async () => {
    const { ui, server, bluetooth, unmount } = mount();
    const pending = deferred();
    server.connect = () => pending.promise;
    const setup = ui.connectBLE();
    await Promise.resolve();
    unmount();
    server.connected = true;
    pending.resolve(server);
    await setup;
    assert.equal(server.connected, false);
    await ui.connectBLE();
    assert.equal(bluetooth.picks, 1);
});

test('post-flash serial reconnect clears its loading state while the BLE picker owns the connection', async () => {
    let portOpens = 0;
    let portLookups = 0;
    const port = { getInfo: () => ({ usbProductId: 123 }), open: async () => { portOpens++; } };
    const serial = { getPorts: async () => { portLookups++; return [port]; } };
    const { ui, bluetooth, device, server, loading } = mount(new Map(), { serial, scheduleTimeout: queueMicrotask });
    const picker = deferred();
    bluetooth.requestDevice = () => picker.promise;

    const connecting = ui.connectBLE();
    assert.deepEqual(loading(), { serial: false, ble: true });
    const reconnecting = ui.reconnectAfterFlash();
    assert.deepEqual(loading(), { serial: true, ble: true });
    await reconnecting;

    assert.equal(portLookups, 1);
    assert.equal(portOpens, 0);
    assert.deepEqual(loading(), { serial: false, ble: true });
    picker.resolve(device);
    await connecting;
    assert.equal(server.connects, 1);
    assert.deepEqual(loading(), { serial: false, ble: false });
    await ui.disconnect();
});

test('six-channel Band to three-channel Lite drops muscle, notch and unused HPF keys', async () => {
    const { ui, device } = mount();
    device.name = 'NPG 6CH';
    await ui.connectBLE();
    assert.deepEqual(ui.appliedEXGFiltersRef.current, { 0: 4, 1: 4, 2: 4, 3: 4, 4: 4, 5: 4 });
    assert.deepEqual(ui.appliedHPFiltersRef.current, { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 });
    ui.appliedFiltersRef.current = { 0: 50, 5: 60 };
    await ui.disconnect();
    device.name = 'NPG 3CH';
    device.lite = true;
    await ui.connectBLE();
    assert.deepEqual(ui.appliedEXGFiltersRef.current, {});
    assert.deepEqual(ui.appliedFiltersRef.current, {});
    assert.deepEqual(ui.appliedHPFiltersRef.current, { 0: 1, 1: 1, 2: 1 });
    ui.removeHPFFromAllChannels([0, 1, 2]);
    assert.deepEqual(ui.appliedHPFiltersRef.current, {});
    await ui.disconnect();
});

test('serial initializes only its own filter defaults before reading the first packet', async () => {
    const { ui } = mount();
    ui.appliedEXGFiltersRef.current = { 0: 4, 5: 4 };
    ui.appliedFiltersRef.current = { 1: 50 };
    ui.appliedHPFiltersRef.current = { 5: 1 };
    ui.maxCanvasElementCountRef.current = 2;
    ui.isDeviceConnectedRef.current = true;
    let firstRead;
    ui.readerRef.current = { read: async () => {
        firstRead = structuredClone([ui.appliedEXGFiltersRef.current, ui.appliedFiltersRef.current,
            ui.appliedHPFiltersRef.current]);
        return { done: true };
    } };
    await ui.readData();
    assert.deepEqual(firstRead, [{}, {}, { 0: 1, 1: 1 }]);
});

test('BLE listens before START and rechecks the cached rate by device ID, not name', async () => {
    const storage = new Map();
    for (const [id, name, initial, actual] of [
        ['a', 'one', 125, 250], ['a', 'two', 250, 256], ['b', 'two', 125, 125], ['a', 'two', 256, 333],
    ]) {
        const { ui, clock, emit, device, rates, pending, rows } = mount(storage);
        Object.assign(device, { id, name });
        await ui.connectBLE();
        assert.equal(rows.length, 10);
        assert.deepEqual(rates, [initial]);
        assert.equal(pending.at(-1), true);
        for (let i = 1; i <= 6 * actual / 10; i++) {
            clock.time = i * 10000 / actual;
            emit();
        }
        assert.equal(pending.at(-1), false);
        assert.deepEqual(rates, initial === actual ? [initial] : [initial, actual]);
        await ui.disconnect();
    }
});

test('brief silence is recoverable; an expired BLE timer cannot close a later session', async () => {
    const { ui, server, timers, clock, emit, rates } = mount();
    await ui.connectBLE();
    clock.time = 2000;
    timers[0]();
    assert.equal(server.connected, true);
    emit();
    clock.time = 3000;
    timers[0]();
    assert.equal(server.connected, true);
    await ui.disconnect();
    ui.formatPortInfo({ usbVendorId: 1 }, '', { sampling_rate: 777 });
    timers[0]();
    assert.equal(rates.at(-1), 777);
    await ui.connectBLE();
    clock.time = 12000;
    timers[0]();
    assert.ok(ui.bleRef.current);
    timers[1]();
    assert.equal(ui.bleRef.current, null);
    await ui.disconnect();
});

for (const name of ['SecurityError', 'NotAllowedError', 'NotSupportedError', 'NotFoundError', 'AbortError']) {
    test(`BLE chooser ${name}: show guidance only for blocked access and allow retry`, async () => {
        const { ui, bluetooth, errors, loading, device, server } = mount();
        bluetooth.requestDevice = async () => { throw new DOMException(name === 'NotFoundError' ? 'User cancelled the requestDevice() chooser.' : 'chooser failed', name); };
        await ui.connectBLE();
        if (name === 'NotFoundError' || name === 'AbortError') assert.deepEqual(errors, []);
        else {
            assert.equal(errors.length, 1);
            assert.match(errors[0], /Bluetooth.*(settings|permissions).*USB/i);
        }
        assert.equal(loading().ble, false);
        bluetooth.requestDevice = async () => device;
        await ui.connectBLE();
        assert.ok(server.connected);
        await ui.disconnect();
    });
}

test('an unavailable Bluetooth adapter is not a cancelled chooser', async () => {
    const { ui, bluetooth, errors, loading, device, server } = mount();
    bluetooth.requestDevice = async () => { throw new DOMException('Bluetooth adapter not available.', 'NotFoundError'); };
    await ui.connectBLE();
    assert.match(errors[0], /Bluetooth.*on/i);
    assert.equal(loading().ble, false);
    bluetooth.requestDevice = async () => device;
    await ui.connectBLE();
    assert.ok(server.connected);
    await ui.disconnect();
});

test('missing Web Bluetooth shows actionable guidance', async () => {
    const { ui, nav, errors } = mount();
    delete nav.bluetooth;
    await ui.connectBLE();
    assert.match(errors[0], /Bluetooth.*HTTPS/i);
});

test('missing Web Bluetooth on an HTTPS page explains how to enable it', async () => {
    const { ui, nav, errors } = mount();
    delete nav.bluetooth;
    const secure = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
    Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
    try {
        await ui.connectBLE();
    } finally {
        if (secure) Object.defineProperty(globalThis, 'isSecureContext', secure);
        else delete globalThis.isSecureContext;
    }
    assert.match(errors[0], /Web Bluetooth is off/);
});

test('a verified device cache restores the legacy plot rate before the first row', async () => {
    const {ui,device,rates,sweeps}=mount(new Map([['chords:ble-rate-v2:test-id','1000']]));
    device.name='NPG-Lite-Band-3CH:12:34';
    await ui.connectBLE();assert.deepEqual(rates,[1000]);assert.equal(sweeps.at(-1),false);
    await ui.disconnect();
});

test('short delivery slowdowns cannot override a known legacy chart scale', async () => {
    for (const name of ['NPG-Lite-3CH:10:AB', 'NPG-Lite-Band-3CH:12:CD']) {
        const { ui, device, rates, clock, emit } = mount();
        device.name = name;
        await ui.connectBLE();
        for (let i = 1; i <= 8; i++) { clock.time = i * 65; emit(10); }
        assert.deepEqual(rates, [500]);
        await ui.disconnect();
    }
});

test('rapid preview changes the provisional timebase once without persisting it', async () => {
    const storage = new Map();
    const { ui, clock, emit, pending, rates } = mount(storage);
    await ui.connectBLE();
    assert.deepEqual(rates, [125]);
    for (let i = 1; i <= 50; i++) {
        clock.time = i * 20;
        emit();
    }
    assert.deepEqual(rates, [125, 500]);
    assert.equal(storage.size, 0);
    assert.deepEqual(pending, [true]);
    for (let i = 51; i <= 250; i++) {
        clock.time = i * 20;
        emit();
    }
    assert.deepEqual(rates, [125, 500]);
    assert.deepEqual(pending, [true, false]);
    assert.deepEqual([...storage.values()], ['500']);
    await ui.disconnect();
});

test('blocked storage and missing IDs do not break acquisition or share a cache', async () => {
    const blocked = () => { throw new Error('storage unavailable'); };
    for (const [storage, id] of [[{ get: blocked, set: blocked }, 'a'], [new Map(), undefined]]) {
        const { ui, device, clock, emit, pending, rates } = mount(storage);
        device.id = id;
        await ui.connectBLE();
        for (let i = 1; i <= 100; i++) {
            clock.time = i * 40;
            emit();
        }
        assert.deepEqual(rates, [125, 250]);
        assert.equal(pending.at(-1), false);
        if (storage instanceof Map) assert.equal(storage.size, 0);
        await ui.disconnect();
    }
});
test('normal NPG Lite ignores a stale IMU service and does not adopt Band filters', async () => {
    const {ui,device,render,panels}=mount();
    for (const n of [3,6]) {
        device.name=`NPG-Lite-${n}CH:AB:CD`;
        await ui.connectBLE();
        assert.equal(panels.at(-1),false);
        assert.equal(render().isBand,false);
        assert.deepEqual(ui.appliedEXGFiltersRef.current,{});
        await ui.disconnect();
    }
});
test('Band without motion keeps its Band controls and preset',async()=>{
    const {ui,device,render}=mount();device.info='4348010002000100f40100000c023f003f00aec3';await ui.connectBLE();
    assert.equal(render().isBand,true);
    assert.deepEqual(Object.values(ui.appliedEXGFiltersRef.current),[4,4,4,4,4,4]);
    await ui.disconnect();
});
test('empty custom stop time on blur is not a second invalid submission',()=>{
    const {ui,errors}=mount();ui.handlecustomTimeInputSet();assert.deepEqual(errors,[]);
});
test('a temporary delivery warning clears when nominal throughput returns',async()=>{
    const {ui,device,render,clock,emit,timers}=mount();device.info='4348010002000100f40100000c0207000700b8e6';await ui.connectBLE();
    clock.time=2000;emit(800);timers.at(-1)();assert.match(render().streamWarning,/unexpected rate/);
    clock.time=4000;emit(1000);timers.at(-1)();assert.equal(render().streamWarning,'');
    await ui.disconnect();
});
