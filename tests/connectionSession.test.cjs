const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

const noop = () => {};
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
        async getCharacteristic() { return new Characteristic(); },
    };
    const device = { name: 'NPG', gatt: server };
    const bluetooth = { picks: 0, async requestDevice() { this.picks++; return device; } };
    const mod = {};
    const code = compile(body + `return { connectBLE, disconnect, bleRef }; }; export default Connection;`);
    new Function('exports', 'require', 'navigator', 'Worker', 'setInterval', code)(mod,
        id => id === './bleNotifications' ? ble : mocks, { bluetooth },
        class { postMessage() {} addEventListener() {} }, noop);
    const ui = mod.default(new Proxy({ selectedChannels: [1] }, { get: (obj, k) => obj[k] ?? noop }));
    const unmount = effects.find(fn => fn.toString().includes('mountedRef.current = true'))();
    return { ui, bluetooth, server, device, unmount };
}

test('a pending stop blocks reconnect to the same server and double clicks open one picker', async () => {
    const { ui, bluetooth, server } = mount();
    const stop = Promise.withResolvers();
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
    const pending = Promise.withResolvers();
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
