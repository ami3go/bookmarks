import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMeminfo, readMemoryStatus } from '../src/memory-status.js';

const KIB = 1024;

const MEMINFO = [
    'MemTotal:       62000000 kB',
    'MemFree:        10000000 kB',
    'MemAvailable:   26000000 kB',
    'Buffers:          500000 kB',
    'Cached:          8000000 kB',
    'SwapTotal:     100000000 kB',
    'SwapFree:        64000000 kB',
    'HugePages_Total:       0',
    '',
].join('\n');

test('parses RAM and swap usage into bytes, using MemAvailable rather than MemFree', () => {
    assert.deepEqual(parseMeminfo(MEMINFO), {
        ramTotal: 62000000 * KIB,
        ramUsed: (62000000 - 26000000) * KIB,
        swapTotal: 100000000 * KIB,
        swapUsed: (100000000 - 64000000) * KIB,
    });
});

test('reports zero swap usage when the host has no swap', () => {
    const text = MEMINFO
        .replace('SwapTotal:     100000000 kB', 'SwapTotal:             0 kB')
        .replace('SwapFree:        64000000 kB', 'SwapFree:              0 kB');
    const result = parseMeminfo(text);
    assert.equal(result.swapTotal, 0);
    assert.equal(result.swapUsed, 0);
    assert.equal(result.ramUsed, (62000000 - 26000000) * KIB);
});

test('returns null when required fields are missing', () => {
    for (const field of ['MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree']) {
        const text = MEMINFO.split('\n').filter(line => !line.startsWith(`${field}:`)).join('\n');
        assert.equal(parseMeminfo(text), null, `missing ${field} must be rejected`);
    }
});

test('returns null for garbage, empty, or non-string input', () => {
    assert.equal(parseMeminfo('not meminfo at all'), null);
    assert.equal(parseMeminfo(''), null);
    assert.equal(parseMeminfo(null), null);
    assert.equal(parseMeminfo(undefined), null);
    assert.equal(parseMeminfo(42), null);
});

test('returns null for malformed or inconsistent values', () => {
    assert.equal(parseMeminfo(MEMINFO.replace('MemTotal:       62000000 kB', 'MemTotal:       lots kB')), null);
    assert.equal(parseMeminfo(MEMINFO.replace('MemAvailable:   26000000 kB', 'MemAvailable:   -5 kB')), null);
    // MemAvailable above MemTotal would produce negative used RAM.
    assert.equal(parseMeminfo(MEMINFO.replace('MemAvailable:   26000000 kB', 'MemAvailable:   99000000 kB')), null);
    assert.equal(parseMeminfo(MEMINFO.replace('SwapFree:        64000000 kB', 'SwapFree:       200000000 kB')), null);
    assert.equal(parseMeminfo(MEMINFO.replace('MemTotal:       62000000 kB', 'MemTotal:              0 kB')), null);
});

test('readMemoryStatus spawns cat /proc/meminfo without administrator rights and parses it', async () => {
    const calls = [];
    const cockpit = {
        spawn: async (args, options) => {
            calls.push({ args, options });
            return MEMINFO;
        },
    };

    const result = await readMemoryStatus(cockpit);
    assert.deepEqual(calls, [{ args: ['cat', '/proc/meminfo'], options: { err: 'ignore' } }]);
    assert.deepEqual(result, parseMeminfo(MEMINFO));
});

test('readMemoryStatus returns null when the read fails or returns garbage', async () => {
    assert.equal(await readMemoryStatus({ spawn: async () => { throw new Error('spawn failed'); } }), null);
    assert.equal(await readMemoryStatus({ spawn: async () => 'garbage' }), null);
    assert.equal(await readMemoryStatus({}), null);
});