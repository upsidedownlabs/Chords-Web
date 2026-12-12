import test from "node:test";
import assert from "node:assert/strict";
import { decodeImu } from "../src/components/plotTiming.ts";

test("IMU keeps signed big-endian rows, offsets and counters, flags truncated tails", () => {
    const bytes = Uint8Array.of(42, 255, 128, 0, 127, 255, 255, 255, 0, 0, 1, 0, 2, 0, 3, 99);
    const packet = decodeImu(new DataView(bytes.buffer, 1));
    assert.deepEqual(packet.rows, [[255, -32768, 32767, -1], [0, 1, 2, 3]]);
    assert.equal(packet.trailingBytes, 1);
    assert.equal(decodeImu(new DataView(bytes.buffer, 1, 14)).trailingBytes, 0);
});
import { AccelClock } from "../src/components/plotTiming.ts";
const burst = n => Array.from({ length: n }, (_, i) => [i, i + 1, -16384, 0]);
const ticks = (clock, n, rate = 1000) => Array.from({ length: n }, () => clock.tick(rate)?.[0] ?? null);

test("FIFO bursts start immediately, hold for exactly one period and expire", () => {
    const clock = new AccelClock();
    assert.deepEqual(ticks(clock, 2), [null, null]);
    clock.receive(burst(2), 0);
    assert.deepEqual(ticks(clock, 21), [...Array(10).fill(1/32768), ...Array(10).fill(2/32768), null]);
    clock.receive(burst(1), 20);
    assert.deepEqual(clock.tick(500), [1/32768, -0.5, 0]);
});
test("rate measurement excludes the first batch and adapts to ODR changes", () => {
    const clock = new AccelClock();
    clock.receive(burst(20), 0);
    ticks(clock, 200);
    for (let ms = 100; ms <= 1000; ms += 100) {
        clock.receive(burst(5), ms);
        if (ms < 1000) ticks(clock, 100);
    }
    assert.deepEqual(ticks(clock, 21).slice(19), [1/32768, 2/32768]);
    ticks(clock, 79);
    for (let ms = 1100; ms <= 2000; ms += 100) {
        clock.receive(burst(20), ms);
        if (ms < 2000) ticks(clock, 100);
    }
    assert.deepEqual(ticks(clock, 7).slice(5), [1/32768, 2/32768]);
});
test("bounded backlog reports evictions and breaks the trace before fresh data", () => {
    const clock = new AccelClock();
    assert.equal(clock.receive(burst(60), 0), 10);
    assert.deepEqual(ticks(clock, 2), [null, 11/32768]);
});

test("in-packet discontinuities break the trace; packet resets and byte wrap do not", () => {
    const clock = new AccelClock();
    clock.receive([[255, 1, 0, 0], [0, 2, 0, 0], [2, 3, 0, 0]], 0);
    clock.receive(burst(1), 20);
    assert.deepEqual(ticks(clock, 5, 100), [1/32768, 2/32768, null, 3/32768, 1/32768]);
});
