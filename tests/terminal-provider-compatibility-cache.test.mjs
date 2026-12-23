import test from 'node:test';
import assert from 'node:assert/strict';

import {
    checkTerminalProviderCompatibilityCached,
} from '../src/terminal-provider-compatibility-cache.js';

const TTYD_HELP = [
    '--interface value',
    '--port value',
    '--writable',
    '--base-path value',
].join('\n');

test('caches successful results but not failed ones', async () => {
    const calls = [];
    const cockpit = {
        spawn: async (argv, options) => {
            calls.push({ argv, options });
            if (argv[1] === '--version')
                return 'ttyd version 1.7.7';
            if (argv[1] === '--help')
                return TTYD_HELP;
            throw new Error('unexpected command');
        },
        message: error => error.message,
    };

    // First call - should probe and cache
    const result1 = await checkTerminalProviderCompatibilityCached(cockpit, 'ttyd', '/usr/bin/ttyd');
    assert.equal(result1.supported, true);
    assert.equal(result1.available, true);
    assert.equal(calls.length, 2); // version and help calls

    // Second call - should use cache
    const result2 = await checkTerminalProviderCompatibilityCached(cockpit, 'ttyd', '/usr/bin/ttyd');
    assert.equal(result2.supported, true);
    assert.equal(result2.available, true);
    assert.equal(calls.length, 2); // No additional calls

    // Third call - should still use cache
    const result3 = await checkTerminalProviderCompatibilityCached(cockpit, 'ttyd', '/usr/bin/ttyd');
    assert.equal(result3.supported, true);
    assert.equal(result3.available, true);
    assert.equal(calls.length, 2); // No additional calls
});

test('re-probes failed results by making multiple calls', async () => {
    const calls = [];
    const cockpit = {
        spawn: async (argv, options) => {
            calls.push({ argv, options });
            if (argv[1] === '--version')
                throw new Error('not found');
            if (argv[1] === '--help')
                throw new Error('not found');
            throw new Error('unexpected command');
        },
        message: error => error.message,
    };

    // First call - should probe and fail, so not cache
    const result1 = await checkTerminalProviderCompatibilityCached(cockpit, 'ttyd', '/opt/ttyd/ttyd');
    assert.equal(result1.available, false);
    assert.equal(result1.supported, false);
    assert.equal(calls.length, 2); // version and help calls

    // Second call - should probe again (not cached), so we get 4 calls total
    const result2 = await checkTerminalProviderCompatibilityCached(cockpit, 'ttyd', '/opt/ttyd/ttyd');
    assert.equal(result2.available, false);
    // The failed probe was not cached, so it ran again (4 spawn calls in total)
    assert.equal(calls.length, 4); 
});