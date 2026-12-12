import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateDetector } from '../src/components/bleRate';

for (const rate of [250, 500, 1000]) {
    test(`${rate} sps: normalize delayed ticks and tolerate notification jitter`, () => {
        const measure = createRateDetector(100);
        assert.equal(measure(2 * rate - 10, 2100), null);
        assert.equal(measure(2 * rate + 10, 4100), rate);
        assert.equal(measure(rate - 20, 5100), rate);
    });
}

test('a burst, implausible window or reconnect cannot confirm a new rate', () => {
    const measure = createRateDetector(0);
    assert.equal(measure(500, 1000), null);
    assert.equal(measure(1000, 2000), null);
    assert.equal(measure(500, 3000), null);
    assert.equal(measure(500, 4000), 500);
    assert.equal(measure(10, 5000), null);
    assert.equal(measure(10, 6000), null);
    assert.equal(measure(250, 7000), null);
    assert.equal(createRateDetector(7000)(250, 8000), null);
});
