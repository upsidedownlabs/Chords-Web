import test from 'node:test';
import assert from 'node:assert/strict';
import { splitRecordingName } from '../src/components/recordingName';

test('keep the date, duplicate index, stream and extension together without renaming', () => {
    for (const tail of ['-20261217-002409-015.csv', '-20261217-002409-015-2-Accel.csv',
        '-20261217-002409-Accel-2.csv', '-20261217-002409-015-Accel.csv', '-Accel.csv', '.csv']) {
        const prefix = 'Muscle-test-' + 'A'.repeat(48);
        assert.deepEqual(splitRecordingName(prefix + tail), [prefix, tail]);
    }
    assert.deepEqual(splitRecordingName('Arm.csv'), ['Arm', '.csv']);
    assert.deepEqual(splitRecordingName('old'), ['old', '']);
});
