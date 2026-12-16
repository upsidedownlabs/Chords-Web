import test from 'node:test';
import assert from 'node:assert/strict';
import timing from './plotTiming.cjs';
const { AccelClock } = timing;

test('INFO Band distinguishes wrap from missing rows between notifications', () => {
    const clock = new AccelClock(100);
    clock.receive([[255,1,0,0]],0);
    clock.receive([[0,2,0,0]],10);
    clock.receive([[2,3,0,0]],30);
    const values = Array.from({length: 20},()=>clock.tick(500)?.[0]);
    assert.ok(values[0] && values[5]);
    assert.equal(values[10], undefined);
    assert.ok(values[15]);
});

for (const imu of [101.25, 99]) {
    test(`${imu} Hz motion stays continuous and bounded over three minutes`, () => {
        const clock = new AccelClock();
        let received = 0, displayed = 0;
        for (let k = 0; k < 180 * 50; k++) {
            const length = Math.floor((k + 1) * imu / 50) - received;
            const rows = Array.from({ length }, (_, i) => [i, ++received, 0, 0]);
            assert.equal(clock.receive(rows, k * 20), 0, `overflow at ${k * 20} ms`);
            for (let i = 0; i < 10; i++) {
                const point = clock.tick(500);
                if (k >= 100) assert.ok(point, `starved at ${k * 20} ms`);
                if (point) {
                    const next = point[0] * 32768;
                    assert.ok(next === displayed || next === displayed + 1);
                    displayed = next;
                }
            }
            assert.ok(received - displayed < 12, `falling behind at ${k * 20} ms`);
        }
    });
}

for (const [imu, signal] of [[100, 500], [400, 250], [50, 1000]]) {
    test(`${imu} Hz motion on ${signal} Hz signal during provisional 125 Hz display`, () => {
        const clock = new AccelClock();
        let received = 0;
        for (let k = 0; k < 500; k++) {
            const rows = Array.from({ length: imu / 50 }, (_, i) => [i, ++received, 0, 0]);
            assert.equal(clock.receive(rows, k * 20), 0, `overflow at ${k * 20} ms`);
            let point;
            for (let i = 0; i < signal / 50; i++) {
                point = clock.tick(k < 200 ? 125 : signal, k < 200);
                if (k >= 5) assert.ok(point, `starved at ${k * 20} ms`);
            }
            if (k >= 5) assert.ok(received - point[0] * 32768 <= imu / 10);
        }
    });
}

test('independent burst delivery, signal drift and notification loss', () => {
    const clock = new AccelClock();
    let received = 0, displayed = 0, ticks = 0;
    for (let k = 0; k < 3000; k++) {
        const rows = Array.from({ length: 2 }, (_, i) => [i, ++received, 0, 0]);
        const now = k * 20 + [0, 4, -3, 2][k % 4];
        assert.equal(clock.receive(rows, now), 0);
        // Independent signal notifications (eight samples each, actual 502 Hz).
        const due = 8 * Math.floor((k + 1) * 502 / (50 * 8));
        for (; ticks < due; ticks++) {
            const point = clock.tick(k < 200 ? 125 : 500, k < 200);
            if (k >= 50) assert.ok(point, `starved at ${now} ms`);
            if (point) displayed = point[0] * 32768;
        }
        assert.ok(received - displayed < 15);
    }
    for (let i = 0; i < 250; i++) clock.tick(500);
    assert.equal(clock.tick(500), null);
    assert.equal(clock.receive([[0, 42, 0, 0]], 62000), 0);
    assert.equal(clock.tick(500), null);
    assert.equal(clock.tick(500)[0] * 32768, 42);
});

test('provisional pacing starts once and retains the first queued sample', () => {
    const clock = new AccelClock();
    let started = false;
    for (let k = 0; k < 50; k++) {
        clock.receive([[0, 2 * k + 1, 0, 0], [1, 2 * k + 2, 0, 0]], k * 20);
        for (let i = 0; i < 10; i++) {
            const point = clock.tick(125, true);
            if (started || k >= 3) assert.ok(point);
            if (point && !started) {
                assert.equal(point[0] * 32768, 1);
                started = true;
            }
        }
    }
});

test('a faster than nominal signal clock does not repeatedly drain a regular IMU', () => {
    const clock = new AccelClock();
    for (let k = 0; k < 3000; k++) {
        clock.receive([[0, 1, 0, 0], [1, 2, 0, 0]], k * 20);
        for (let i = 0; i < (k % 25 === 0 ? 11 : 10); i++) {
            const point = clock.tick(500);
            if (k >= 100) assert.ok(point, `starved at ${k * 20} ms`);
        }
    }
});

test('a single late burst cannot pull playback down within the same nominal band', () => {
    const clock = new AccelClock();
    const rows = Array.from({ length: 10 }, (_, i) => [i, i + 1, 0, 0]);
    for (let ms = 0; ms <= 800; ms += 100) {
        clock.receive(rows, ms);
        for (let i = 0; i < 50; i++) clock.tick(500);
    }
    for (let i = 0; i < 50; i++) assert.equal(clock.tick(500), null);
    clock.receive(rows, 1000);
    for (let i = 0; i < 5; i++) assert.equal(clock.tick(500)[0] * 32768, 1);
    assert.equal(clock.tick(500)[0] * 32768, 2);
});

for (const imu of [99, 101.25]) {
    test(`large first burst survives small ${imu} Hz packets while 1000 SPS is unknown`, () => {
        const clock = new AccelClock();
        let received = 0, displayed = 0;
        for (let k = 0; k < 3000; k++) {
            const length = 60 + Math.floor(k * imu / 50) - received;
            const rows = Array.from({ length }, (_, i) => [i, ++received, 0, 0]);
            assert.equal(clock.receive(rows, k * 20), 0, `overflow at ${k * 20} ms`);
            for (let i = 0; i < 20; i++) {
                const point = clock.tick(k < 200 ? 125 : 1000, k < 200);
                if (k < 2) {
                    assert.equal(point, null);
                    continue;
                }
                assert.ok(point, `starved at ${k * 20} ms`);
                const next = point[0] * 32768;
                assert.ok(next === displayed || next === displayed + 1);
                displayed = next;
            }
            if (k >= 200) assert.ok(received - displayed < 12);
        }
        for (let i = 0; i < 200; i++) clock.tick(1000);
        assert.equal(clock.tick(1000), null);
    });
}
