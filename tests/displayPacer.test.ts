import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DisplayPacer } from '../src/components/displayPacer';

for (const rate of [125, 250, 333, 500, 512, 1000, 2000]) {
    test(`40 ms bursts at ${rate} SPS advance on refresh frames, not packet arrivals`, () => {
        const clock = new DisplayPacer<number>();
        const seen: number[] = [];
        let sent = 0;
        for (let t = 0; t <= 60000; t += 2) {
            if (t % 40 === 0) {
                const end = Math.floor((t + 40) * rate / 1000);
                while (sent < end) clock.push(sent++, t, rate, x => seen.push(x));
            }
            if (t === 0) assert.deepEqual(seen, [0]);
            if (t % 16 === 0) {
                const before = seen.length;
                clock.frame(t, rate, x => seen.push(x));
                if (t > 500) {
                    assert.ok(seen.length > before, `stall at ${t}`);
                    assert.ok(seen.length - before <= Math.ceil(rate * 0.019), `jump at ${t}`);
                    assert.ok(sent - seen.length < rate * 0.12);
                }
            }
        }
        clock.frame(60400, rate, x => seen.push(x));
        assert.equal(seen.length, sent);
        assert.ok(seen.every((n, i) => n === i));
    });
}

test('stalls do not bank credit; reset isolates devices and rate changes preserve order', () => {
    const q = new DisplayPacer<number>();
    const rows: number[] = [];
    const draw = (n: number) => rows.push(n);
    for (let i = 0; i < 20; i++) q.push(i, 0, 125, draw);
    q.frame(12, 500, draw);
    q.frame(500, 500, draw);
    assert.deepEqual(rows, Array.from({ length: 20 }, (_, i) => i));
    for (let i = 20; i < 40; i++) q.push(i, 3000, 500, draw);
    q.frame(3002, 500, draw);
    assert.ok(rows.length < 25);
    q.reset();
    q.push(77, 3100, 500, draw);
    q.frame(3500, 500, draw);
    assert.equal(rows.at(-1), 77);
    assert.ok(!rows.includes(39));
});
