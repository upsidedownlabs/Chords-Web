import test from "node:test";
import assert from "node:assert/strict";
import timing from "./plotTiming.cjs";
const { AccelClock, decodeImu, Sweep } = timing;

test("IMU keeps signed big-endian rows, offsets and counters, flags truncated tails", () => {
    const bytes = Uint8Array.of(42, 255, 128, 0, 127, 255, 255, 255, 0, 0, 1, 0, 2, 0, 3, 99);
    const packet = decodeImu(new DataView(bytes.buffer, 1));
    assert.deepEqual(packet.rows, [[255, -32768, 32767, -1], [0, 1, 2, 3]]);
    assert.equal(packet.trailingBytes, 1);
    assert.equal(decodeImu(new DataView(bytes.buffer, 1, 14)).trailingBytes, 0);
});

const burst = n => Array.from({ length: n }, (_, i) => [i, i + 1, -16384, 0]);
const ticks = (clock, n, rate = 1000) => Array.from({ length: n }, () => clock.tick(rate)?.[0] ?? null);

test('400 Hz motion stays current on a 250 Hz plot after rate detection', () => {
    const clock = new AccelClock();
    for (let i = 0; i < 250; i++) {
        const rows = Array.from({ length: 8 }, (_, j) => [j, i * 8 + j, 0, 0]);
        const dropped = clock.receive(rows, i * 20);
        const points = ticks(clock, 5, 250);
        if (i > 55) {
            assert.equal(dropped, 0);
            assert.ok(Math.abs(points[4] * 32768 - (i * 8 + 6)) <= 2);
        }
    }
});

test("missing notifications do not turn 100 Hz motion into 50 Hz", () => {
    const clock = new AccelClock();
    for (const ms of [0, 200, 400, 600]) {
        clock.receive(burst(20), ms);
        ticks(clock, 200);
    }
    assert.ok(ticks(clock, 400).every(x => x === null));
    clock.receive(burst(20), 1200);
    assert.deepEqual(ticks(clock, 11), [...Array(10).fill(1 / 32768), 2 / 32768]);
});

test("forward IMU gaps retain elapsed periods; ambiguous jumps break once", () => {
    const clock = new AccelClock();
    clock.receive([0, 3, 3, 2, 130].map((c, i) => [c, i + 1, 0, 0]), 0);
    assert.deepEqual(ticks(clock, 100), [1, null, null, 2, null, 3, null, 4, null, 5]
        .flatMap(x => Array(10).fill(x === null ? null : x / 32768)));
});

for (const stride of [1, 2]) {
    test(`ten IMU rows per 200 ms with stride ${stride} preserve ${stride * 50} Hz`, () => {
        const arrivals = Array.from({ length: 212 }, (_, i) => i * 200 + ([6, 181, 211].includes(i) ? 30 : 0));
        const clock = new AccelClock();
        const rows = burst(10).map((row, i) => [(250 + i * stride) % 256, ...row.slice(1)]);
        for (let i = 0; i < arrivals.length - 1; i++) {
            const dropped = clock.receive(rows, arrivals[i]);
            if (stride === 2) assert.equal(dropped, 0, `display drops at ${arrivals[i]} ms`);
            ticks(clock, arrivals[i + 1] - arrivals[i]);
        }

        assert.equal(clock.receive(rows, arrivals.at(-1)), 0);
        const expected = rows.flatMap(([, x], i) => stride === 1
            ? Array(20).fill(x / 32768)
            : [...Array(10).fill(x / 32768), ...Array(i < rows.length - 1 ? 10 : 0).fill(null)]);
        const plotted = ticks(clock, 201);
        assert.deepEqual(plotted.slice(0, 21), expected.slice(0, 21));
        assert.deepEqual(plotted, [...expected, ...Array(201 - expected.length).fill(null)]);
    });
}

for (const warm of [false, true]) {
    test(`sparse 1.6 s bursts preserve all 73 periods and expire (warm: ${warm})`, () => {
        const clock = new AccelClock();
        if (warm) {
            for (let ms = 0; ms <= 1000; ms += 200) {
                clock.receive(burst(10), ms);
                ticks(clock, 200);
            }
        }
        for (let k = 0; k < 8; k++) {
            const rows = burst(10).map(([, x], i) => [(250 + i * 8) % 256, x + 10 * k, 0, 0]);
            assert.equal(clock.receive(rows, (warm ? 2600 : 0) + k * 1600), 0);
            const plotted = ticks(clock, 1600);
            assert.equal(plotted[0], rows[0][1] / 32768);
            if (warm || k >= 2) {
                const expected = rows.flatMap(([, x]) => [...Array(20).fill(x / 32768), ...Array(140).fill(null)]);
                assert.deepEqual(plotted, expected);
            }
        }
    });
}

test("a real outage before lock discards the previous sparse packet and held row", () => {
    const clock = new AccelClock();
    const packet = burst(10).map(([, x], i) => [i * 8, x, 0, 0]);
    clock.receive(packet, 0);
    assert.equal(clock.tick(1000)[0], 1 / 32768);
    assert.equal(clock.receive(packet.map(([n, x]) => [n, x + 10, 0, 0]), 4000), 9);
    assert.deepEqual(ticks(clock, 12), [null, ...Array(10).fill(11 / 32768), null]);
});

test("every supported IMU and signal rate displays the latest due row after detection", () => {
    for (const imu of [10, 25, 50, 100, 200, 400]) {
        for (const signal of [250, 500, 1000]) {
            const clock = new AccelClock();
            const rows = burst(imu / 5);
            for (let ms = 0; ms <= 1000; ms += 200) {
                clock.receive(rows, ms);
                ticks(clock, signal / 5, signal);
            }
            // Drain any break inserted when discarding the pre-detection backlog.
            ticks(clock, 2, signal);
            for (let ms = 1200; ms <= 3000; ms += 200) {
                assert.equal(clock.receive(rows, ms), 0);
                const expected = Array.from({ length: signal / 5 }, (_, i) =>
                    (1 + Math.floor(i * imu / signal)) / 32768);
                assert.deepEqual(ticks(clock, signal / 5, signal), expected, `${imu} Hz on ${signal} Hz`);
            }
        }
    }
});

test("FIFO bursts start immediately, hold for exactly one period and expire", () => {
    const clock = new AccelClock();
    assert.deepEqual(ticks(clock, 2), [null, null]);
    clock.receive(burst(2), 0);
    assert.deepEqual(ticks(clock, 21), [...Array(10).fill(1 / 32768), ...Array(10).fill(2 / 32768), null]);
    clock.receive(burst(1), 20);
    assert.deepEqual(clock.tick(500), [1 / 32768, -0.5, 0]);
});

test("rate measurement excludes the first batch and adapts to ODR changes", () => {
    const clock = new AccelClock();
    clock.receive(burst(20), 0);
    ticks(clock, 200);
    for (let ms = 100; ms <= 1000; ms += 100) {
        clock.receive(burst(5), ms);
        if (ms < 1000) ticks(clock, 100);
    }
    assert.deepEqual(ticks(clock, 21).slice(19), [1 / 32768, 2 / 32768]);
    ticks(clock, 79);
    for (let ms = 1100; ms <= 2000; ms += 100) {
        clock.receive(burst(20), ms);
        if (ms < 2000) ticks(clock, 100);
    }
    assert.deepEqual(ticks(clock, 7).slice(5), [1 / 32768, 2 / 32768]);
});

test("a 420-byte first notification plays from the first row through expiry", () => {
    const clock = new AccelClock();
    assert.equal(clock.receive(burst(60), 0), 0);
    assert.deepEqual(ticks(clock, 600), burst(60).flatMap(([, x]) => Array(10).fill(x / 32768)));
    assert.equal(clock.tick(1000), null);
});

test("bounded backlog reports evictions and breaks the trace before fresh data", () => {
    const clock = new AccelClock();
    for (let i = 0; i < 5; i++) assert.equal(clock.receive(burst(10), 0), 0);
    assert.equal(clock.receive(burst(10), 0), 10);
    assert.deepEqual(ticks(clock, 2), [null, 1 / 32768]);
});

test("in-packet discontinuities break the trace; packet resets and byte wrap do not", () => {
    const clock = new AccelClock();
    clock.receive([[255, 1, 0, 0], [0, 2, 0, 0], [2, 3, 0, 0]], 0);
    clock.receive(burst(1), 20);
    assert.deepEqual(ticks(clock, 5, 100), [1 / 32768, 2 / 32768, null, 3 / 32768, 1 / 32768]);
});

test("live and historical plots use one cursor through signal loss and wrap", () => {
    const ready = Array(6).fill(false);
    const sweep = new Sweep(5, ready);
    const live = [];
    let tick = 0;
    for (const count of [254, 255, 2, 3]) {
        sweep.push([count, count], [1, 2], () => [++tick, 0, 1], (i, row) => { live[i] = row; });
    }
    assert.deepEqual(sweep.at(1, 0), [254, NaN, 1, 0, 1]);
    assert.deepEqual(sweep.at(1, 2), [NaN, NaN, 3, 0, 1]);
    assert.deepEqual(sweep.at(1, 3), [NaN, NaN, 4, 0, 1]);
    assert.deepEqual(sweep.at(1, 4), [2, NaN, 5, 0, 1]);
    assert.deepEqual(live[0], [3, NaN, 6, 0, 1]);
    assert.deepEqual(sweep.at(0, 0), live[0]);
    assert.equal(sweep.at(0, 1), undefined); // live cursor gap
    assert.deepEqual(sweep.at(0, 2), live[2]);
    assert.equal(ready.filter(Boolean).length, 1);
});

test("wrap is continuous; duplicate/backward counts mark breaks, not 255 phantom frames", () => {
    const sweep = new Sweep(10, []);
    const out = [];
    for (const count of [255, 0, 0, 250]) {
        sweep.push([count, count], [1], () => null, (_, row) => out.push(row[0]));
    }
    assert.deepEqual(out, [255, 0, NaN, 0, NaN, 250]);
});

for (const flags of [1, 4]) {
    test(`no-motion Sweep breaks on Band flag ${flags} when 256 lost rows look contiguous`, () => {
        const sweep = new Sweep(4, []);
        const out = [];
        const push = (seq, flags) => sweep.push(
            Object.assign([seq % 256, seq], { deviceTime: { seq, flags } }),
            [1], () => null, (_, row) => out.push(row[0]));
        push(0, flags); // no leading gap before the first sample
        push(257, flags);
        push(258, 2); // estimated timing alone is continuous
        assert.deepEqual(out, [0, NaN, 257, 258]);
        assert.deepEqual(sweep.at(1, 1), [NaN]);
        push(261, flags);
        assert.deepEqual(out.slice(4), [NaN, NaN, 261]); // preserve forward counter gaps
    });
}

test("only five complete windows survive; resume inserts a break, not paused samples", () => {
    const ready = Array(6).fill(true);
    const sweep = new Sweep(2, ready);
    const push = x => sweep.push([x, x], [1], () => null, () => {});
    for (let i = 0; i < 14; i++) push(i);
    assert.equal(ready.filter(Boolean).length, 5);
    assert.equal(sweep.at(6, 0), undefined);
    assert.deepEqual(sweep.at(5, 0), [4]);
    sweep.interrupt();
    push(90);
    assert.deepEqual(sweep.at(1, 0), [NaN]);
    assert.deepEqual(sweep.at(1, 1), [90]);
    assert.deepEqual(sweep.at(2, 1), [13]);
    const reset = new Sweep(3, ready);
    assert.equal(ready.some(Boolean), false);
    assert.equal(reset.at(1, 1), undefined);
});

test("a long outage is not evidence for a slower sensor or a reason to replay stale FIFO rows", () => {
    const clock = new AccelClock();
    clock.receive(burst(10), 0);
    ticks(clock, 2);
    assert.equal(clock.receive(burst(3), 4000), 9);
    assert.deepEqual(ticks(clock, 12), [null, ...Array(10).fill(1 / 32768), 2 / 32768]);
});

test("signal rate changes do not reset the measured IMU rate or lose the pending batch", () => {
    const clock = new AccelClock();
    for (let ms = 0; ms <= 1000; ms += 100) {
        clock.receive(burst(5), ms);
        if (ms < 1000) ticks(clock, 100);
    }
    ticks(clock, 10);
    assert.deepEqual(ticks(clock, 6, 500), [...Array(5).fill(1 / 32768), 2 / 32768]);
});
