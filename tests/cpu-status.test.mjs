import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateCpuUsage, parseProcStat, readCpuStatus } from '../src/cpu-status.js';

const sample = (values) => 'cpu  ' + values.join(' ') + '\n';

test('parses aggregate CPU counters and ignores per-core rows', () => {
    assert.deepEqual(parseProcStat([
        'cpu  100 20 30 400 50 6 7 8 9 10',
        'cpu0 50 10 15 200 25 3 3 4',
    ].join('\n')), {
        counters: [100, 20, 30, 400, 50, 6, 7, 8],
        total: 621,
        idle: 450,
    });
});

test('first sample establishes a baseline without reporting utilization', () => {
    const current = parseProcStat(sample([10, 0, 5, 80, 5, 0, 0, 0]));
    assert.deepEqual(calculateCpuUsage(null, current), { state: 'baseline', utilization: null });
});

test('calculates busy percentage from counter deltas', () => {
    const previous = parseProcStat(sample([100, 0, 50, 800, 50, 0, 0, 0]));
    const current = parseProcStat(sample([120, 0, 70, 830, 60, 0, 0, 0]));
    const result = calculateCpuUsage(previous, current);
    assert.equal(result.state, 'ok');
    assert.equal(result.utilization, 50);
});

test('counts both idle and iowait as idle time', () => {
    const previous = parseProcStat(sample([0, 0, 0, 100, 100, 0, 0, 0]));
    const current = parseProcStat(sample([0, 0, 0, 150, 150, 0, 0, 0]));
    assert.equal(calculateCpuUsage(previous, current).utilization, 0);
});

test('rejects malformed or missing aggregate counters', () => {
    for (const text of ['', 'garbage', 'cpu 1 2 3', 'cpu 1 2 x 4'])
        assert.equal(parseProcStat(text), null);
    assert.equal(parseProcStat(null), null);
});

test('rejects counter reset and non-monotonic counters', () => {
    const previous = parseProcStat(sample([10, 10, 10, 100, 10, 0, 0, 0]));
    const reset = parseProcStat(sample([9, 10, 10, 110, 10, 0, 0, 0]));
    assert.equal(calculateCpuUsage(previous, reset).state, 'error');
});

test('handles zero-delta intervals without division by zero', () => {
    const previous = parseProcStat(sample([10, 10, 10, 100, 10, 0, 0, 0]));
    const current = parseProcStat(sample([10, 10, 10, 100, 10, 0, 0, 0]));
    assert.equal(calculateCpuUsage(previous, current).state, 'unavailable');
    assert.equal(calculateCpuUsage(previous, current).utilization, undefined);
});

test('rejects mismatched samples and impossible percentage values', () => {
    const previous = parseProcStat(sample([10, 10, 10, 100, 10, 0, 0, 0]));
    assert.equal(calculateCpuUsage(previous, { counters: [1, 2] }).state, 'error');
});

test('reads /proc/stat through Cockpit spawn with argument array', async () => {
    const calls = [];
    const result = await readCpuStatus({
        spawn: async (args, options) => {
            calls.push({ args, options });
            return sample([10, 0, 5, 80, 5, 0, 0, 0]);
        },
    });
    assert.deepEqual(calls, [{ args: ['head', '-n', '1', '/proc/stat'], options: { err: 'ignore' } }]);
    assert.equal(result.state, 'baseline');
    assert.ok(Number.isFinite(result.sampledAt));
});

test('returns a useful error when CPU telemetry cannot be read', async () => {
    const result = await readCpuStatus({ spawn: async () => { throw new Error('denied'); } });
    assert.equal(result.state, 'error');
    assert.match(result.error, /denied/);
});
