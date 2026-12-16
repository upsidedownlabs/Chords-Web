import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardProfile, sameUsbPort } from '../src/components/boards';

test('WHORU determines the schema; USB disambiguates matching variants only', () => {
    const wifi = { usbVendorId: 0x2341, usbProductId: 4098 };
    assert.equal(boardProfile('uno-r4', wifi)?.field_pid, 4098);
    assert.equal(boardProfile('UNO-R4', {})?.sampling_rate, 500);
    assert.equal(boardProfile('ESP32-S3', { usbProductId: 4097 })?.sampling_rate, 250);
    assert.equal(boardProfile('NPG-LITE-6CH', { usbProductId: 4097 })?.channel_count, 6);
    assert.equal(boardProfile('unknown', wifi), undefined);
    assert.equal(boardProfile('', { usbProductId: 4097 }), undefined);
});

test('stored USB records cannot cross vendors or reuse legacy PID-only records', () => {
    const port = { usbVendorId: 0x2341, usbProductId: 67 };
    assert.ok(sameUsbPort(port, port));
    assert.equal(sameUsbPort(port, { ...port, usbVendorId: 123 }), false);
    assert.equal(sameUsbPort(port, { ...port, usbProductId: 66 }), false);
    assert.equal(sameUsbPort(port, { usbProductId: 67 }), false);
    assert.equal(sameUsbPort({}, {}), false);
});
