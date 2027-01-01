import assert from 'node:assert/strict';
import test from 'node:test';

import {
    agentOfEmpiresRunning,
    isAgentOfEmpiresService,
    rewriteAgentOfEmpiresUrl,
    startAgentOfEmpires,
    stopAgentOfEmpires,
} from '../src/agent-of-empires.js';
import { launcherStates, openService } from '../src/service-runtime.js';

function aoeService(overrides = {}) {
    const bindHost = overrides.bindHost || '0.0.0.0';
    return {
        id: 'aoe-test',
        type: 'application-launcher',
        name: 'Agent of Empires',
        applicationLauncher: {
            command: '/usr/local/bin/aoe',
            args: ['serve', '--host', bindHost, '--daemon'],
            bindHost,
            port: 8080,
            startupTimeoutSeconds: 3,
            urlCommand: '/usr/local/bin/aoe',
            urlArgs: ['url'],
            ...overrides,
        },
    };
}

function pendingTab() {
    const body = {
        style: {},
        children: [],
        replaceChildren() { this.children = []; },
        append(...nodes) { this.children.push(...nodes); },
    };
    const navigations = [];
    return {
        tab: {
            closed: false,
            opener: {},
            document: {
                title: '',
                body,
                createElement(tag) { return { tag, textContent: '' }; },
            },
            location: { replace: value => navigations.push(value) },
        },
        navigations,
    };
}

test('recognizes existing Agent of Empires launcher bookmarks', () => {
    assert.equal(isAgentOfEmpiresService(aoeService()), true);
    assert.equal(isAgentOfEmpiresService({
        type: 'application-launcher',
        applicationLauncher: { command: 'aoe', args: ['serve'], urlCommand: 'aoe', urlArgs: ['url'] },
    }), true);
    assert.equal(isAgentOfEmpiresService({
        type: 'application-launcher',
        applicationLauncher: { command: 'other', args: ['serve'], urlCommand: 'other', urlArgs: ['url'] },
    }), false);
});

test('recognizes an AoE launcher with flags typed on the serve line', () => {
    const service = aoeService({
        args: ['serve --dangerously-allow-plaintext-remote', '--host', '0.0.0.0', '--daemon', '--port', '{port}'],
        port: 47309,
    });
    assert.equal(isAgentOfEmpiresService(service), true);
});

test('an AoE launcher with flags on the serve line starts via the native daemon, not systemd-run', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[0] === 'ss')
                return '';
            if (args[1] === 'serve' && args[2] === '--status')
                throw new Error('not running');
            if (args[1] === 'serve' && args.includes('--daemon'))
                return '';
            if (args[1] === 'url')
                return 'http://127.0.0.1:47309/?token=t\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };
    const service = aoeService({
        args: ['serve --dangerously-allow-plaintext-remote', '--host', '0.0.0.0', '--daemon', '--port', '{port}'],
        port: 47309,
    });

    const result = await startAgentOfEmpires(cockpit, service, '192.168.31.55');
    assert.equal(result.reused, false);
    assert.equal(result.url, 'http://192.168.31.55:47309/?token=t');
    assert.equal(calls.some(args => args[0] === 'systemd-run'), false);
    const serve = calls.find(args => args.includes('--daemon'));
    assert.deepEqual(serve, [
        '/usr/local/bin/aoe', 'serve', '--host', '0.0.0.0', '--daemon',
        '--dangerously-allow-plaintext-remote', '--port', '47309',
    ]);
});

test('rewrites aoe url host while preserving token, path, port, and query', () => {
    assert.equal(
        rewriteAgentOfEmpiresUrl('http://127.0.0.1:8080/dashboard?token=abc123&view=home', 'mini-pc.local'),
        'http://mini-pc.local:8080/dashboard?token=abc123&view=home'
    );
});

test('keeps a reachable non-local aoe url host untouched', () => {
    assert.equal(
        rewriteAgentOfEmpiresUrl('http://192.168.31.55:58500/?token=abc123', 'mini-pc.local'),
        'http://192.168.31.55:58500/?token=abc123'
    );
    assert.equal(
        rewriteAgentOfEmpiresUrl('http://192.168.31.55:58500/?token=abc123', '192.168.31.55'),
        'http://192.168.31.55:58500/?token=abc123'
    );
});

test('still rewrites localhost and 0.0.0.0 aoe url hosts', () => {
    assert.equal(
        rewriteAgentOfEmpiresUrl('http://localhost:8080/?token=abc123', '192.168.1.20'),
        'http://192.168.1.20:8080/?token=abc123'
    );
    assert.equal(
        rewriteAgentOfEmpiresUrl('http://0.0.0.0:58500/?token=abc123', '192.168.1.20'),
        'http://192.168.1.20:58500/?token=abc123'
    );
});

test('clicking a running AoE bookmark checks status, fetches aoe url, and opens its token URL', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[1] === 'serve' && args[2] === '--status')
                return 'running';
            if (args[1] === 'url')
                return 'http://127.0.0.1:8080/?token=running-token\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };
    const { tab, navigations } = pendingTab();

    await openService(aoeService(), {
        cockpit,
        hostname: 'mini-pc.local',
        openWindow: () => tab,
    });

    assert.deepEqual(calls, [
        ['/usr/local/bin/aoe', 'serve', '--status'],
        ['/usr/local/bin/aoe', 'url'],
    ]);
    assert.equal(calls.some(args => args.includes('--daemon')), false);
    assert.deepEqual(navigations, ['http://mini-pc.local:8080/?token=running-token']);
});

test('a running AoE daemon is never restarted just because aoe url is unavailable', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[1] === 'serve' && args[2] === '--status')
                return 'running';
            if (args[1] === 'url')
                throw new Error('temporary URL lookup failure');
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    await assert.rejects(
        () => startAgentOfEmpires(cockpit, aoeService({ startupTimeoutSeconds: 0 }), 'mini-pc.local'),
        /is running but .*aoe url.*usable token URL/
    );
    assert.equal(calls.some(args => args.includes('--daemon')), false);
});

test('stopped AoE starts as a daemon, then opens the token URL returned by aoe url', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[1] === 'serve' && args[2] === '--status')
                throw new Error('not running');
            if (args[1] === 'serve' && args.includes('--daemon'))
                return '';
            if (args[1] === 'url')
                return 'http://localhost:8080/?token=new-token\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    const result = await startAgentOfEmpires(cockpit, aoeService(), '192.168.1.20');
    assert.equal(result.reused, false);
    assert.equal(result.url, 'http://192.168.1.20:8080/?token=new-token');
    assert.deepEqual(calls.find(a => a.includes('--daemon')), ['/usr/local/bin/aoe', 'serve', '--host', '0.0.0.0', '--daemon', '--dangerously-allow-plaintext-remote']);
});

test('AoE adds allowed-host when Cockpit is reached by hostname', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[1] === 'serve' && args[2] === '--status')
                throw new Error('not running');
            if (args[1] === 'serve' && args.includes('--daemon'))
                return '';
            if (args[1] === 'url')
                return 'http://127.0.0.1:8080/?token=name-token\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    await startAgentOfEmpires(cockpit, aoeService(), 'mini-pc.local');
    assert.deepEqual(calls.find(a => a.includes('--daemon')), [
        '/usr/local/bin/aoe', 'serve', '--host', '0.0.0.0', '--daemon', '--dangerously-allow-plaintext-remote', '--allowed-host', 'mini-pc.local',
    ]);
});

test('AoE running state and stop use the native daemon commands', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[1] === 'serve' && args[2] === '--status')
                return 'running';
            if (args[1] === 'serve' && args[2] === '--stop')
                return '';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };
    const service = aoeService();

    assert.equal(await agentOfEmpiresRunning(cockpit, service), true);
    const states = await launcherStates([service], cockpit);
    assert.equal(states.get(service.id), 'running');
    await stopAgentOfEmpires(cockpit, service);

    assert.ok(calls.some(args => args[1] === 'serve' && args[2] === '--status'));
    assert.ok(calls.some(args => args[1] === 'serve' && args[2] === '--stop'));
    assert.equal(calls.some(args => args[0] === 'systemctl'), false);
});

test('agentOfEmpiresRunning returns false when cockpit.spawn rejects for executable lookup', async () => {
    const cockpit = {
        spawn: async args => {
            if (args[0] === 'command' && args[1] === '-v') {
                throw new Error('Executable "aoe" was not found ...');
            }
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };
    const service = aoeService();

    assert.equal(await agentOfEmpiresRunning(cockpit, service), false);
});

test('AoE starts on a free port when the configured port is already listening', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[0] === 'ss')
                return 'LISTEN 0 4096 127.0.0.1:47300 0.0.0.0:*\n';
            if (args[1] === 'serve' && args[2] === '--status')
                throw new Error('not running');
            if (args[1] === 'serve' && args.includes('--daemon'))
                return '';
            if (args[1] === 'url')
                return 'http://127.0.0.1:8080/?token=t\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    const service = aoeService();
    service.applicationLauncher.port = 47300;
    const result = await startAgentOfEmpires(cockpit, service, '192.168.1.20');
    assert.equal(result.url, 'http://192.168.1.20:8080/?token=t');
    const serve = calls.find(a => a.includes('--daemon'));
    assert.equal(serve.includes('--port'), false);
});

test('AoE daemon starts with the aoe folder first on PATH', async () => {
    const options = [];
    const cockpit = {
        spawn: async (args, opts) => {
            if (args[0] === 'ss')
                return '';
            if (args[1] === 'serve' && args[2] === '--status')
                throw new Error('not running');
            if (args[1] === 'serve' && args.includes('--daemon')) {
                options.push(opts);
                return '';
            }
            if (args[1] === 'url')
                return 'http://127.0.0.1:8080/?token=t\n';
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    await startAgentOfEmpires(cockpit, aoeService(), '192.168.1.20');
    assert.ok(options[0].environ[0].startsWith('PATH=/usr/local/bin:'));
});
