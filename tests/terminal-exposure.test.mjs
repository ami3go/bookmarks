import assert from 'node:assert/strict';
import test from 'node:test';

import { isNetworkExposedAddress } from '../src/host-address.js';
import {
    APP_TYPE_AGENT_OF_EMPIRES,
    APP_TYPE_BTOP,
    APP_TYPE_FISH,
    APP_TYPE_GOTTY,
    APP_TYPE_MC,
    APP_TYPE_TTYD,
    createAddAppDraft,
} from '../src/add-app.js';
import { normalizeImportedConfiguration } from '../src/import-config.js';
import {
    TERMINAL_EXPOSURE_ACK_KEY,
    needsExposureAcknowledgement,
    rememberExposureAcknowledgement,
    terminalExposure,
} from '../src/terminal-exposure.js';
import {
    NEW_TERMINAL_LAUNCHER_AUTO_STOP_MINUTES,
    buildLauncherService,
    buildSystemdRunArguments,
    launcherDraft,
    normalizeTerminalLauncher,
} from '../src/terminal-launcher.js';

function terminalService(overrides = {}, launcherOverrides = {}) {
    return {
        id: 'term-1',
        type: 'gotty-launcher',
        name: 'Terminal',
        url: 'http://{host}:47200/cb-gotty-term-1/',
        gottyLauncher: { provider: 'gotty', binary: 'gotty', command: 'bash', port: 47200, address: '{host}', ...launcherOverrides },
        ...overrides,
    };
}

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
}

test('new terminal launchers default to the Cockpit host address and a finite auto-stop', () => {
    assert.equal(NEW_TERMINAL_LAUNCHER_AUTO_STOP_MINUTES, 60);
    const draft = launcherDraft(null, 47221);
    assert.equal(draft.address, '{host}');
    assert.equal(draft.autoStopMinutes, '60');

    for (const type of [APP_TYPE_GOTTY, APP_TYPE_TTYD, APP_TYPE_MC, APP_TYPE_BTOP, APP_TYPE_FISH])
        assert.equal(createAddAppDraft(type, 47221).autoStopMinutes, '60', type);
    // Agent of Empires is a persistent background service, not a terminal.
    assert.equal(createAddAppDraft(APP_TYPE_AGENT_OF_EMPIRES, 8080).autoStopMinutes, '0');
});

test('launchers saved without a timeout keep running without one (nothing is rewritten)', () => {
    const legacy = terminalService();
    assert.equal(normalizeTerminalLauncher(legacy.gottyLauncher).autoStopMinutes, 0);
    assert.equal(launcherDraft(legacy).autoStopMinutes, '0');

    // Saving an unchanged launcher through the editor keeps it as it was.
    const resaved = buildLauncherService(launcherDraft(legacy), legacy);
    assert.equal(resaved.gottyLauncher.autoStopMinutes, 0);
    assert.equal(resaved.gottyLauncher.address, '{host}');

    const imported = normalizeImportedConfiguration({ services: [legacy, terminalService({ id: 'term-2' }, { port: 47201, autoStopMinutes: 0 })] }, 'mini-pc.local');
    assert.deepEqual(imported.services.map(service => service.gottyLauncher.autoStopMinutes), [0, 0]);
});

test('exposure is judged by the address {host} expands to on this page, for both providers', () => {
    for (const provider of ['gotty', 'ttyd']) {
        const exposure = (address, hostname) => terminalExposure(terminalService({}, { provider, binary: provider, address }), hostname);

        for (const hostname of ['mini-pc.local', '192.168.1.20', '2001:db8::1', '[2001:db8::1]'])
            assert.equal(exposure('{host}', hostname).exposed, true, `${provider} {host} on ${hostname}`);
        for (const hostname of ['localhost', '127.0.0.1', '127.0.1.1', '[::1]', '::1'])
            assert.equal(exposure('{host}', hostname).exposed, false, `${provider} {host} on ${hostname}`);

        assert.equal(exposure('127.0.0.1', 'mini-pc.local').exposed, false);
        assert.equal(exposure('[::1]', 'mini-pc.local').exposed, false);
        assert.equal(exposure('0.0.0.0', 'localhost').exposed, true);
        assert.equal(exposure('::', 'localhost').exposed, true);
        assert.equal(exposure('192.168.1.20', 'localhost').exposed, true);

        const details = exposure('{host}', 'mini-pc.local');
        assert.equal(details.provider, provider);
        assert.equal(details.address, 'mini-pc.local');
        assert.equal(details.port, 47200);
    }

    assert.equal(isNetworkExposedAddress('[::1]'), false);
    assert.equal(isNetworkExposedAddress('::ffff:127.0.0.1'), false);
    assert.equal(isNetworkExposedAddress('[2001:db8::1]'), true);
    assert.equal(terminalExposure({ type: 'docker-launcher' }, 'mini-pc.local'), null);
    assert.equal(terminalExposure({ name: 'Plain bookmark', url: 'http://x.test' }, 'mini-pc.local'), null);
});

test('the acknowledgement covers one launcher, provider, address and port', () => {
    const storage = memoryStorage();
    const service = terminalService();
    assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', storage), true);

    rememberExposureAcknowledgement(service, 'mini-pc.local', storage);
    assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', storage), false);
    assert.deepEqual(JSON.parse(storage.values.get(TERMINAL_EXPOSURE_ACK_KEY)), ['term-1|gotty|mini-pc.local|47200']);

    assert.equal(needsExposureAcknowledgement(terminalService({}, { port: 47201 }), 'mini-pc.local', storage), true, 'another port');
    assert.equal(needsExposureAcknowledgement(terminalService({ id: 'term-2' }), 'mini-pc.local', storage), true, 'another launcher');
    assert.equal(needsExposureAcknowledgement(terminalService({}, { provider: 'ttyd' }), 'mini-pc.local', storage), true, 'another provider');
    assert.equal(needsExposureAcknowledgement(service, '192.168.1.20', storage), true, 'another address');
    assert.equal(needsExposureAcknowledgement(terminalService({}, { address: '0.0.0.0' }), 'mini-pc.local', storage), true, 'a wider bind');
});

test('loopback and non-terminal services never ask, and nothing is stored for them', () => {
    const storage = memoryStorage();
    const loopback = terminalService({}, { address: '127.0.0.1' });
    assert.equal(needsExposureAcknowledgement(loopback, 'mini-pc.local', storage), false);
    assert.equal(needsExposureAcknowledgement(terminalService(), 'localhost', storage), false);
    rememberExposureAcknowledgement(loopback, 'mini-pc.local', storage);
    assert.equal(storage.values.size, 0);

    for (const service of [{ id: 'a', type: 'application-launcher' }, { id: 'd', type: 'docker-launcher' }, { id: 'b', name: 'Bookmark', url: 'http://x.test' }, null])
        assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', storage), false);
});

test('unusable storage asks every time instead of failing or skipping the confirmation', () => {
    const service = terminalService();
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', blocked), true);
    assert.doesNotThrow(() => rememberExposureAcknowledgement(service, 'mini-pc.local', blocked));
    assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', undefined), true);
    assert.doesNotThrow(() => rememberExposureAcknowledgement(service, 'mini-pc.local', undefined));

    for (const stored of ['{not json', '{"a":1}', '42', '[1,{"x":2}]'])
        assert.equal(needsExposureAcknowledgement(service, 'mini-pc.local', memoryStorage({ [TERMINAL_EXPOSURE_ACK_KEY]: stored })), true, stored);
});

test('remembered acknowledgements are bounded, keeping the most recent', () => {
    const storage = memoryStorage();
    for (let index = 0; index < 250; index += 1)
        rememberExposureAcknowledgement(terminalService({ id: `term-${index}` }), 'mini-pc.local', storage);
    const stored = JSON.parse(storage.values.get(TERMINAL_EXPOSURE_ACK_KEY));
    assert.equal(stored.length, 200);
    assert.equal(needsExposureAcknowledgement(terminalService({ id: 'term-249' }), 'mini-pc.local', storage), false);
    assert.equal(needsExposureAcknowledgement(terminalService({ id: 'term-0' }), 'mini-pc.local', storage), true);
});

test('both providers start writable on the expanded address; launcher arguments never reach the terminal server', () => {
    for (const provider of ['gotty', 'ttyd']) {
        const bind = provider === 'gotty' ? '--address' : '--interface';
        const write = provider === 'gotty' ? '--permit-write' : '--writable';
        const service = buildLauncherService({
            ...launcherDraft(null, 47200),
            id: `argv-${provider}`,
            name: 'Terminal',
            provider,
            binary: provider,
            command: 'bash',
            args: '--credential\nuser:secret',
        });

        const lan = buildSystemdRunArguments(service, '192.168.1.20');
        assert.equal(lan[lan.indexOf(bind) + 1], '192.168.1.20', provider);
        assert.ok(lan.includes(write), provider);
        assert.ok(lan.includes('--property=RuntimeMaxSec=3600'), provider);

        const local = buildSystemdRunArguments(service, '127.0.0.1');
        assert.equal(local[local.indexOf(bind) + 1], '127.0.0.1', provider);

        // `args` follow the command, so they are arguments of `bash`, not options
        // of gotty/ttyd: Cockpit Bookmarks cannot add authentication or TLS.
        assert.ok(lan.indexOf('--credential') > lan.indexOf('bash'), provider);
    }
});
