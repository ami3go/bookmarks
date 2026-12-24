import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
    launcherStates,
    openService,
    parseLauncherStates,
    readServiceOutput,
    stopAndRemoveService,
} from '../src/service-runtime.js';

function pendingTab() {
    const body = {
        style: {},
        children: [],
        replaceChildren() { this.children = []; },
        append(...nodes) { this.children.push(...nodes); },
    };
    const document = {
        title: '',
        body,
        createElement(tag) {
            return { tag, textContent: '' };
        },
    };
    const navigations = [];
    return {
        tab: {
            closed: false,
            opener: {},
            document,
            location: { replace: value => navigations.push(value) },
        },
        navigations,
    };
}

test('application launcher opens a pending tab synchronously before startup resolves', async () => {
    const { tab, navigations } = pendingTab();
    const opens = [];
    let resolveStart;
    const startPromise = new Promise(resolve => { resolveStart = resolve; });
    const service = {
        id: 'app-one',
        type: 'application-launcher',
        name: 'App One',
        url: 'http://{host}:47300/cb-app-app-one/',
    };

    const operation = openService(service, {
        cockpit: {},
        hostname: 'mini-pc.local',
        openWindow: (...args) => {
            opens.push(args);
            return tab;
        },
        startApplication: () => startPromise,
    });

    assert.deepEqual(opens, [['about:blank', '_blank']]);
    assert.equal(tab.opener, null);
    assert.equal(tab.document.title, 'Starting application…');
    assert.deepEqual(navigations, []);

    resolveStart({ url: 'http://mini-pc.local:47300/session' });
    await operation;
    assert.deepEqual(navigations, ['http://mini-pc.local:47300/session']);
});

test('launcher startup failures stay in the pending tab with a useful error', async () => {
    const { tab, navigations } = pendingTab();
    const service = {
        id: 'terminal-one',
        type: 'gotty-launcher',
        name: 'Terminal One',
        url: 'http://{host}:47200/cb-gotty-terminal-one/',
    };

    await openService(service, {
        cockpit: { message: error => error.message },
        hostname: 'mini-pc.local',
        openWindow: () => tab,
        startTerminal: async () => { throw new Error('provider missing'); },
    });

    assert.equal(tab.document.title, 'Could not start terminal');
    assert.equal(tab.document.body.children.at(-1).textContent, 'provider missing');
    assert.deepEqual(navigations, []);
});

test('docker launcher starts its container before navigating the pending tab', async () => {
    const { tab, navigations } = pendingTab();
    const opens = [];
    const starts = [];
    const service = {
        id: 'web',
        type: 'docker-launcher',
        name: 'Web',
        url: 'http://{host}:47300/',
    };

    await openService(service, {
        cockpit: {},
        hostname: 'mini-pc.local',
        openWindow: (...args) => {
            opens.push(args);
            return tab;
        },
        startDocker: async (...args) => {
            starts.push(args);
            return { url: 'http://mini-pc.local:47300/' };
        },
    });

    assert.deepEqual(opens, [['about:blank', '_blank']]);
    assert.equal(starts.length, 1);
    assert.equal(starts[0][1], service);
    assert.equal(starts[0][2], 'mini-pc.local');
    assert.deepEqual(navigations, ['http://mini-pc.local:47300/']);
});

test('docker launcher startup failures stay in the pending tab', async () => {
    const { tab, navigations } = pendingTab();

    await openService({ id: 'web', type: 'docker-launcher', name: 'Web', url: 'http://{host}:47300/' }, {
        cockpit: { message: error => error.message },
        hostname: 'mini-pc.local',
        openWindow: () => tab,
        startDocker: async () => { throw new Error('Docker permission denied.'); },
    });

    assert.equal(tab.document.title, 'Could not start container');
    assert.equal(tab.document.body.children.at(-1).textContent, 'Docker permission denied.');
    assert.deepEqual(navigations, []);
});

test('launcher state parsing and lookup use one batched systemctl query', async () => {
    const output = [
        'Id=cockpit-bookmarks-gotty-term.service',
        'ActiveState=active',
        '',
        'Id=cockpit-bookmarks-app-web.service',
        'ActiveState=failed',
        '',
    ].join('\n');
    assert.deepEqual(
        [...parseLauncherStates(output)],
        [
            ['cockpit-bookmarks-gotty-term.service', 'running'],
            ['cockpit-bookmarks-app-web.service', 'failed'],
        ]
    );

    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            return output;
        },
    };
    const services = [
        { id: 'term', type: 'gotty-launcher' },
        { id: 'web', type: 'application-launcher' },
        { id: 'plain', url: 'http://example.test' },
    ];
    const states = await launcherStates(services, cockpit);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], [
        'systemctl', '--user', 'show', '--property=Id', '--property=ActiveState', '--',
        'cockpit-bookmarks-gotty-term.service',
        'cockpit-bookmarks-app-web.service',
    ]);
    assert.equal(states.get('term'), 'running');
    assert.equal(states.get('web'), 'failed');
    assert.equal(states.has('plain'), false);
});

test('launcherStates returns stopped states when aoe executable lookup fails', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            // Simulate that the aoe command is not found
            if (args[0] === 'command' && args[1] === '-v') {
                throw new Error('Executable "aoe" was not found ...');
            }
            // For systemctl, return empty output to simulate no services
            if (args[0] === 'systemctl') {
                return '';
            }
            throw new Error(`Unexpected command: ${args.join(' ')}`);
        },
    };

    const aoeService = {
        id: 'aoe-test',
        type: 'application-launcher',
        integration: 'agent-of-empires',
        applicationLauncher: {
            command: 'aoe',
            args: ['serve', '--host', '0.0.0.0', '--daemon'],
            bindHost: '0.0.0.0',
            port: 8080,
            startupTimeoutSeconds: 3,
            urlCommand: 'aoe',
            urlArgs: ['url'],
        },
    };

    const terminalService = {
        id: 'terminal-test',
        type: 'gotty-launcher',
        name: 'Terminal Test',
        url: 'http://{host}:47200/cb-gotty-terminal-test/',
    };

    const states = await launcherStates([aoeService, terminalService], cockpit);

    // Should return stopped for both services even though one is AoE and one is terminal
    assert.equal(states.get('aoe-test'), 'stopped');
    assert.equal(states.get('terminal-test'), 'stopped');
});

test('deleting a Docker launcher stops and removes its container; other launchers are only stopped', async () => {
    const commands = [];
    const cockpit = {
        spawn: async args => {
            commands.push(args.join(' '));
            if (args[0] === 'docker' && args[1] === 'inspect')
                return 'running\n';
            return '';
        },
    };

    await stopAndRemoveService({ id: 'web', type: 'docker-launcher', name: 'Web', dockerLauncher: { image: 'nginx:latest', containerName: 'web-1' } }, cockpit);
    assert.ok(commands.includes('docker stop web-1'), commands.join('\n'));
    assert.ok(commands.includes('docker rm -f web-1'), commands.join('\n'));

    commands.length = 0;
    await stopAndRemoveService({ id: 'term', type: 'gotty-launcher', name: 'Terminal' }, cockpit);
    assert.deepEqual(commands, ['systemctl --user stop cockpit-bookmarks-gotty-term.service']);
});

test('Docker output is capped in bytes, not read as tens of thousands of lines', async () => {
    const service = { id: 'web', type: 'docker-launcher', dockerLauncher: { image: 'nginx:latest', containerName: 'web-1' } };
    // Run the generated command for real against a fake docker that prints 10000 long lines.
    const directory = mkdtempSync(join(tmpdir(), 'bookmarks-docker-logs-'));
    try {
        const docker = join(directory, 'docker');
        writeFileSync(docker, '#!/bin/sh\n[ "$1 $2 $3 $4" = "logs --tail 1000 web-1" ] || exit 3\nseq 1 10000 | sed "s/$/ $(printf %080d 0)/"\n');
        chmodSync(docker, 0o755);
        const calls = [];
        const cockpit = {
            spawn: async args => {
                calls.push(args);
                const result = spawnSync(args[0], args.slice(1), {
                    encoding: 'utf8',
                    env: { ...process.env, PATH: `${directory}:${process.env.PATH}` },
                });
                if (result.status !== 0)
                    throw new Error(result.stderr || `exit status ${result.status}`);
                return result.stdout;
            },
        };

        const output = await readServiceOutput(service, cockpit, 4096);
        assert.deepEqual(calls[0].slice(-3), ['1000', 'web-1', '4096']);
        assert.ok(Buffer.byteLength(output) <= 4096, `${Buffer.byteLength(output)} bytes`);
        assert.ok(Buffer.byteLength(output) > 4000, `${Buffer.byteLength(output)} bytes`);
        assert.match(output, /10000 0+\n$/);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('Docker output stays within the byte cap when tail returns more, without splitting characters', async () => {
    const service = { id: 'web', type: 'docker-launcher', dockerLauncher: { image: 'nginx:latest', containerName: 'web-1' } };
    // 10011 bytes: the cut lands inside a two-byte character.
    const cockpit = { spawn: async () => `${'é'.repeat(5000)}final line\n` };
    const output = await readServiceOutput(service, cockpit, 4096);
    assert.ok(Buffer.byteLength(output) <= 4096, `${Buffer.byteLength(output)} bytes`);
    assert.equal(output.includes('\uFFFD'), false);
    assert.match(output, /^é+final line\n$/);
});
