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
class Filter { setbits() {} setSamplingRate() {} }
class Characteristic extends EventTarget {
    async writeValue() {}
    async startNotifications() {}
    async stopNotifications() {}
}

// Exercise the component handlers without rendering the page or opening a device picker.
function mount() {
    const source = readFileSync('src/components/Connection.tsx', 'utf8');
    const body = source.slice(0, source.indexOf('    const viewControls =')).replaceAll('import.meta.url', "'https://localhost/'");
    const compile = code => ts.transpileModule(code, { fileName: 'Connection.tsx', compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const ble = {};
    new Function('exports', compile(readFileSync('src/components/bleNotifications.ts', 'utf8')))(ble);
    const effects = [];
    const hooks = { useState: value => [value, noop], useRef: current => ({ current }),
        useCallback: fn => fn, useEffect: fn => effects.push(fn), useReducer: () => [0, noop] };
    const mocks = { ...hooks, default: hooks, useTheme: () => ({}), useRouter: noop,
        Notch: Filter, EXGFilter: Filter, HighPassFilter: Filter, createRateDetector: noop,
        toast: { message: noop, error: noop } };
    const server = {
        connected: false, connects: 0,
        async connect() { this.connects++; this.connected = true; return this; },
        disconnect() { this.connected = false; },
        async getPrimaryService() { return this; },
        async getCharacteristic(uuid) {
            if (device.lite && uuid === ui.IMU_CHAR_UUID) throw new DOMException('no IMU', 'NotFoundError');
            return new Characteristic();
        },
    };
    const device = { name: 'NPG', gatt: server };
    const bluetooth = { picks: 0, async requestDevice() { this.picks++; return device; } };
    const mod = {};
    const code = compile(body + `return { connectBLE, disconnect, bleRef, IMU_CHAR_UUID,
        appliedEXGFiltersRef, appliedHPFiltersRef, appliedFiltersRef, removeHPFFromAllChannels,
        readData, readerRef, isDeviceConnectedRef, maxCanvasElementCountRef }; }; export default Connection;`);
    new Function('exports', 'require', 'navigator', 'Worker', 'setInterval', code)(mod,
        id => id === './bleNotifications' ? ble : mocks, { bluetooth },
        class { postMessage() {} addEventListener() {} }, noop);
    const ui = mod.default(new Proxy({ selectedChannels: [1] }, { get: (obj, k) => obj[k] ?? noop }));
    const unmount = effects.find(fn => fn.toString().includes('mountedRef.current = true'))();
    return { ui, bluetooth, server, device, unmount };
}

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
