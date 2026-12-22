import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BleNotifications } from '../src/components/bleNotifications';

class Characteristic extends EventTarget {
    stops = 0;
    async startNotifications() {}
    async stopNotifications() { this.stops++; }
    notify() { this.dispatchEvent(new Event('characteristicvaluechanged')); }
}

const handler = () => {};
test('teardown has a deadline even if an outstanding GATT operation blocks unsubscribe', async () => {
    const {stream,server}=session();
    const data=new Characteristic();
    data.stopNotifications=()=>new Promise<void>(()=>{});
    await stream.subscribe(data,handler);
    await Promise.race([stream.close(), new Promise<void>(resolve=>setTimeout(resolve,1200))]);
    assert.equal(server.connected,false);
});
function session() {
    const server = { connected: true, disconnect() { this.connected = false; } };
    return { server, stream: new BleNotifications(server) };
}

test('only a missing characteristic permits a connection without IMU', async () => {
    const { stream } = session();
    const missing = new DOMException('missing', 'NotFoundError');
    assert.equal(await stream.subscribeIMU(async () => { throw missing; }, handler), null);
    await assert.rejects(stream.subscribeIMU(async () => { throw new Error('lookup'); }, handler), /lookup/);
    const imu = new Characteristic();
    imu.startNotifications = async () => { throw missing; };
    await assert.rejects(stream.subscribeIMU(async () => imu, handler), /missing/);
    await stream.close();
    // One stop before subscribing (clears a leftover session), one at teardown.
    assert.equal(imu.stops, 2);
});

test('an in-flight subscription cannot attach after teardown', async () => {
    const { stream } = session();
    const data = new Characteristic();
    const pending = stream.subscribe(data, () => assert.fail('stale listener'));
    const closing = stream.close();
    await assert.rejects(pending, /closed/);
    await closing;
    data.notify();
});

for (const dropped of [false, true]) {
    test(`cleanup detaches all listeners even if stop fails; dropped=${dropped}`, async () => {
        const { stream, server } = session();
        const imu = new Characteristic();
        const data = new Characteristic();
        let calls = 0;
        const count = () => { calls++; };
        assert.equal(await stream.subscribeIMU(async () => imu, count), imu);
        await stream.subscribe(data, count);
        imu.notify();
        data.notify();
        assert.equal(calls, 2);
        server.connected = !dropped;
        imu.stopNotifications = async () => { throw new Error('lost'); };
        await stream.close();
        await stream.close();
        imu.notify();
        data.notify();
        assert.equal(calls, 2);
        assert.equal(server.connected, false);
        // One stop before subscribing, plus one at teardown unless the link dropped.
        assert.equal(data.stops, dropped ? 1 : 2);
    });
}

test('concurrent close callers share teardown until GATT disconnects', async () => {
    const { stream, server } = session();
    const data = new Characteristic();
    let release!: () => void;
    const stop = { promise: new Promise<void>(resolve => { release = resolve; }) };
    data.stopNotifications = () => stop.promise;
    await stream.subscribe(data, () => assert.fail('listener still attached'));
    const first = stream.close();
    data.notify();
    const second = stream.close();
    assert.equal(first, second);
    assert.equal(server.connected, true);
    release();
    await second;
    assert.equal(server.connected, false);
});
