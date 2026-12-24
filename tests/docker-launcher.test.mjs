import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DOCKER_CONFIG_LABEL,
    DOCKER_LAUNCHER_TYPE,
    buildDockerRunArguments,
    buildDockerService,
    dockerConfigFingerprint,
    dockerContainerState,
    dockerDraft,
    dockerUrl,
    formatDockerPorts,
    normalizeDockerLauncher,
    parseDockerPorts,
    startDockerLauncher,
    stopDockerLauncher,
    removeDockerLauncher,
    validateDockerDraft,
} from '../src/docker-launcher.js';
import { parseDockerStates } from '../src/service-runtime.js';
import { normalizeImportedConfiguration } from '../src/import-config.js';
import { suggestApplicationLauncherPort } from '../src/application-launcher-ports.js';

const BASE = {
    name: 'Nginx',
    containerName: 'nginx-test',
    image: 'nginx:latest',
    ports: '47300:80',
    volumes: '/srv/html:/usr/share/nginx/html:ro',
    environment: 'TZ=Europe/Berlin',
    command: '',
    bindAddress: '0.0.0.0',
    urlPath: '/',
    autoStopMinutes: '0',
    startupTimeoutSeconds: '20',
    group: 'Applications',
    icon: '🐳',
    accent: 'blue',
};

// `label` is the configuration fingerprint label of an existing container ('' when it has none).
function fakeDocker({ state = 'missing', becomeRunning = true, label = '' } = {}) {
    const calls = [];
    const current = { state, label };
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[0] === 'docker' && args[1] === 'inspect') {
                if (current.state === 'missing')
                    return '';
                return args[3].includes('.Config.Labels') ? `${current.label || '<no value>'}\n` : `${current.state}\n`;
            }
            if (args[0] === 'docker' && args[1] === 'run') {
                const labelArgument = args[args.indexOf('--label') + 1] || '';
                current.label = labelArgument.slice(`${DOCKER_CONFIG_LABEL}=`.length);
                current.state = becomeRunning ? 'running' : 'exited';
                return 'container-id';
            }
            if (args[0] === 'docker' && args[1] === 'start') {
                current.state = 'running';
                return 'nginx-test';
            }
            if (args[0] === 'docker' && args[1] === 'stop') {
                current.state = 'exited';
                return 'nginx-test';
            }
            if (args[0] === 'docker' && args[1] === 'rm') {
                current.state = 'missing';
                return 'removed';
            }
            if (args[0] === 'bash' && args[4].includes('docker logs'))
                return current.state === 'missing' ? '' : 'started\nfatal: missing config\n';
            return '';
        },
    };
    return { cockpit, calls, current };
}

test('parses and formats published port mappings', () => {
    assert.deepEqual(parseDockerPorts('47300:80\n443:443/tcp\n53:53/udp'), [
        { host: 47300, container: 80, protocol: 'tcp' },
        { host: 443, container: 443, protocol: 'tcp' },
        { host: 53, container: 53, protocol: 'udp' },
    ]);
    assert.equal(formatDockerPorts('47300:80\n53:53/udp'), '47300:80\n53:53/udp');
});

test('builds a Docker bookmark URL from the first published host port', () => {
    const service = buildDockerService({ ...BASE, id: 'docker-test', urlPath: '/app' });
    assert.equal(service.type, DOCKER_LAUNCHER_TYPE);
    assert.equal(service.integration, 'docker');
    assert.equal(service.url, 'http://{host}:47300/app');
    assert.equal(service.group, 'Applications');
    assert.deepEqual(service.dockerLauncher.ports, [{ host: 47300, container: 80, protocol: 'tcp' }]);
    assert.equal(dockerUrl(service.dockerLauncher), 'http://{host}:47300/app');
});

test('supports https Docker URLs for TLS containers', () => {
    const service = buildDockerService({ ...BASE, id: 'tls-docker', ports: '443:443', urlScheme: 'https' });
    assert.equal(service.url, 'https://{host}:443/');
});

test('generates a stable container name when one is not supplied', () => {
    const service = buildDockerService({ ...BASE, id: 'generated', containerName: '' });
    assert.equal(service.dockerLauncher.containerName, 'cockpit-bookmarks-generated');
});

test('validates Docker-specific fields', () => {
    assert.deepEqual(validateDockerDraft(BASE), {});
    const errors = validateDockerDraft({
        ...BASE,
        name: '',
        image: '-bad image',
        ports: '8080',
        volumes: 'missing-target',
        environment: 'NOT VALID',
        bindAddress: 'bad/address',
        autoStopMinutes: '-1',
        startupTimeoutSeconds: '1',
    });
    assert.ok(errors.name);
    assert.ok(errors.image);
    assert.ok(errors.ports);
    assert.ok(errors.volumes);
    assert.ok(errors.environment);
    assert.ok(errors.bindAddress);
    assert.ok(errors.autoStopMinutes);
    assert.ok(errors.startupTimeoutSeconds);
});

test('rejects duplicate host ports', () => {
    const errors = validateDockerDraft({ ...BASE, ports: '47300:80\n47300:81' });
    assert.match(errors.ports, /unique host port/i);
});

test('builds docker run argv without a shell', () => {
    const service = buildDockerService(BASE);
    const argv = buildDockerRunArguments(service);
    assert.deepEqual(argv.slice(0, 5), ['docker', 'run', '--detach', '--name', 'nginx-test']);
    assert.ok(argv.includes('--publish'));
    assert.ok(argv.includes('0.0.0.0:47300:80'));
    assert.ok(argv.includes('--volume'));
    assert.ok(argv.includes('/srv/html:/usr/share/nginx/html:ro'));
    assert.ok(argv.includes('--env'));
    assert.ok(argv.includes('TZ=Europe/Berlin'));
    assert.equal(argv.at(-1), 'nginx:latest');
    assert.equal(argv.includes('sh'), false);
    assert.equal(argv.includes('-c'), false);
});

test('creates a missing container on start', async () => {
    const { cockpit, calls } = fakeDocker();
    const service = buildDockerService({ ...BASE, id: 'create-me' });
    const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
    assert.equal(result.created, true);
    assert.equal(result.url, 'http://mini-pc.local:47300/');
    assert.ok(calls.some(args => args[1] === 'run'));
});

test('starts an existing stopped container instead of recreating it', async () => {
    const service = buildDockerService({ ...BASE, id: 'start-me' });
    const { cockpit, calls } = fakeDocker({ state: 'exited', label: dockerConfigFingerprint(service) });
    const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
    assert.equal(result.created, false);
    assert.ok(calls.some(args => args[1] === 'start'));
    assert.equal(calls.some(args => args[1] === 'run'), false);
});

test('reuses a running container', async () => {
    const service = buildDockerService({ ...BASE, id: 'running' });
    const { cockpit, calls } = fakeDocker({ state: 'running', label: dockerConfigFingerprint(service) });
    const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
    assert.equal(result.reused, true);
    assert.equal(calls.some(args => args[1] === 'run'), false);
});

test('stops a running container and ignores a missing one', async () => {
    const running = fakeDocker({ state: 'running' });
    const service = buildDockerService({ ...BASE, id: 'stop-me' });
    await stopDockerLauncher(running.cockpit, service);
    assert.ok(running.calls.some(args => args[1] === 'stop'));
    assert.equal(running.current.state, 'exited');

    const missing = fakeDocker({ state: 'missing' });
    await stopDockerLauncher(missing.cockpit, service);
    assert.equal(missing.calls.some(args => args[1] === 'stop'), false);
});

test('reads container state and parses batch docker ps output', async () => {
    const { cockpit } = fakeDocker({ state: 'running' });
    assert.equal(await dockerContainerState(cockpit, 'nginx-test'), 'running');
    assert.equal(await dockerContainerState(cockpit, ''), 'missing');

    const states = parseDockerStates('nginx-test\trunning\nold-app\texited\npaused-app\tpaused\n');
    assert.equal(states.get('nginx-test'), 'running');
    assert.equal(states.get('old-app'), 'stopped');
    assert.equal(states.get('paused-app'), 'running');
});

test('draft round-trips formatted fields', () => {
    const service = buildDockerService(BASE);
    const draft = dockerDraft(service);
    assert.equal(draft.containerName, 'nginx-test');
    assert.equal(draft.ports, '47300:80');
    assert.equal(draft.environment, 'TZ=Europe/Berlin');
    assert.deepEqual(validateDockerDraft(draft), {});
});

test('normalizes incomplete launcher values safely', () => {
    const launcher = normalizeDockerLauncher({});
    assert.equal(launcher.bindAddress, '0.0.0.0');
    assert.equal(launcher.urlPath, '/');
    assert.equal(launcher.autoStopMinutes, 0);
    assert.deepEqual(launcher.ports, []);
});

test('imports a Docker launcher through the configuration boundary', () => {
    const imported = normalizeImportedConfiguration({
        schemaVersion: 2,
        services: [{
            type: DOCKER_LAUNCHER_TYPE,
            id: 'import-docker',
            name: 'Imported Nginx',
            dockerLauncher: {
                containerName: 'import-nginx',
                image: 'nginx:latest',
                ports: [{ host: 47310, container: 80, protocol: 'tcp' }],
                volumes: [],
                environment: [],
                command: [],
                bindAddress: '0.0.0.0',
                urlPath: '/',
                autoStopMinutes: 0,
                startupTimeoutSeconds: 20,
            },
        }],
    }, 'mini-pc.local');
    assert.equal(imported.services.length, 1);
    assert.equal(imported.services[0].type, DOCKER_LAUNCHER_TYPE);
    assert.equal(imported.services[0].url, 'http://{host}:47310/');
    assert.equal(imported.services[0].dockerLauncher.containerName, 'import-nginx');
    assert.ok(imported.importInfo.launchers.some(launcher => launcher.kind === 'Docker container'));
});

test('port suggestions account for docker host ports', () => {
    const start = 47300;
    const services = [
        { dockerLauncher: { ports: [{ host: start, container: 80, protocol: 'tcp' }] } },
    ];
    assert.equal(suggestApplicationLauncherPort(services, []), start + 1);
});

test('rejects invalid Docker launcher image', () => {
    assert.throws(() => {
        normalizeImportedConfiguration({
            schemaVersion: 2,
            services: [{
                type: DOCKER_LAUNCHER_TYPE,
                id: 'import-docker',
                name: 'Imported Nginx',
                dockerLauncher: {
                    containerName: 'import-nginx',
                    image: '-bad image',
                    ports: [],
                    volumes: [],
                    environment: [],
                    command: [],
                    bindAddress: '0.0.0.0',
                    urlPath: '/',
                    autoStopMinutes: 0,
                    startupTimeoutSeconds: 20,
                },
            }],
        }, 'mini-pc.local');
    }, /Bookmark 1: /);
});

test('imports a Docker launcher with proper summary', () => {
    const imported = normalizeImportedConfiguration({
        schemaVersion: 2,
        services: [{
            type: DOCKER_LAUNCHER_TYPE,
            id: 'import-docker',
            name: 'Imported Nginx',
            dockerLauncher: {
                containerName: 'import-nginx',
                image: 'nginx:latest',
                ports: [{ host: 47310, container: 80, protocol: 'tcp' }],
                volumes: ['/srv/html:/usr/share/nginx/html:ro'],
                environment: ['TZ=Europe/Berlin'],
                command: ['nginx', '-g', 'daemon off;'],
                bindAddress: '0.0.0.0',
                urlPath: '/',
                autoStopMinutes: 0,
                startupTimeoutSeconds: 20,
            },
        }],
    }, 'mini-pc.local');

    assert.equal(imported.services.length, 1);
    assert.equal(imported.services[0].type, DOCKER_LAUNCHER_TYPE);
    assert.equal(imported.services[0].url, 'http://{host}:47310/');
    assert.equal(imported.services[0].dockerLauncher.containerName, 'import-nginx');
    assert.ok(imported.importInfo.launchers.some(launcher => launcher.kind === 'Docker container'));

    // Check that the summary contains expected values
    const summary = imported.importInfo.launchers[0];
    assert.equal(summary.kind, 'Docker container');
    assert.equal(summary.volumes.length, 1);
    assert.equal(summary.volumes[0], '/srv/html');
    assert.equal(summary.environment.length, 1);
    assert.equal(summary.environment[0], 'TZ'); // Should only contain the key, not the value
    assert.ok(!summary.environment.includes('Europe/Berlin')); // Should not contain the value
});

test('docker run labels the container with a fingerprint of its whole configuration', () => {
    const service = buildDockerService(BASE);
    const argv = buildDockerRunArguments(service);
    const label = argv[argv.indexOf('--label') + 1];
    assert.equal(label, `${DOCKER_CONFIG_LABEL}=${dockerConfigFingerprint(service)}`);
    assert.match(dockerConfigFingerprint(service), /^[0-9a-f]{16}$/);
    assert.equal(dockerConfigFingerprint(buildDockerService(BASE)), dockerConfigFingerprint(service));

    for (const change of [
        { bindAddress: '127.0.0.1' },
        { ports: '47301:80' },
        { volumes: '/srv/other:/usr/share/nginx/html:ro' },
        { environment: 'TZ=UTC' },
        { command: '--debug' },
        { image: 'nginx:1.27' },
    ])
        assert.notEqual(dockerConfigFingerprint(buildDockerService({ ...BASE, ...change })), dockerConfigFingerprint(service), JSON.stringify(change));
});

for (const [description, change] of [
    ['bind address', { bindAddress: '127.0.0.1' }],
    ['volumes', { volumes: '' }],
    ['environment', { environment: 'TZ=UTC' }],
    ['command', { command: '--debug' }],
    ['image', { image: 'nginx:1.27' }],
    ['published ports', { ports: '47301:80' }],
]) {
    test(`recreates a stopped container whose ${description} changed`, async () => {
        const previous = buildDockerService({ ...BASE, id: 'stale' });
        const service = buildDockerService({ ...BASE, ...change, id: 'stale' });
        const { cockpit, calls, current } = fakeDocker({ state: 'exited', label: dockerConfigFingerprint(previous) });
        const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
        assert.equal(result.created, true);
        assert.ok(calls.some(args => args[1] === 'rm'));
        assert.equal(calls.some(args => args[1] === 'start'), false);
        assert.deepEqual(calls.find(args => args[1] === 'run'), buildDockerRunArguments(service));
        assert.equal(current.label, dockerConfigFingerprint(service));
    });
}

test('recreates a running container whose configuration changed', async () => {
    const previous = buildDockerService({ ...BASE, id: 'stale-running' });
    const service = buildDockerService({ ...BASE, bindAddress: '127.0.0.1', id: 'stale-running' });
    const { cockpit, calls } = fakeDocker({ state: 'running', label: dockerConfigFingerprint(previous) });
    const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
    assert.equal(result.reused, false);
    assert.equal(result.created, true);
    assert.ok(calls.some(args => args[1] === 'rm'));
    assert.ok(calls.some(args => args.includes('127.0.0.1:47300:80')));
});

test('recreates a container created without a configuration label', async () => {
    const service = buildDockerService({ ...BASE, id: 'unlabelled' });
    const { cockpit, calls } = fakeDocker({ state: 'exited', label: '' });
    const result = await startDockerLauncher(cockpit, service, 'mini-pc.local');
    assert.equal(result.created, true);
    assert.ok(calls.some(args => args[1] === 'rm'));
    assert.equal(calls.some(args => args[1] === 'start'), false);
});

test('reports a failure to remove an outdated container instead of starting it', async () => {
    const service = buildDockerService({ ...BASE, id: 'stuck' });
    const { cockpit, calls } = fakeDocker({ state: 'exited', label: 'outdated' });
    const spawn = cockpit.spawn;
    cockpit.spawn = async args => {
        if (args[1] === 'rm') {
            calls.push(args);
            throw new Error('removal of container stuck is already in progress');
        }
        return spawn(args);
    };
    await assert.rejects(
        startDockerLauncher(cockpit, service, 'mini-pc.local'),
        /Could not replace the outdated Docker container "nginx-test": removal of container stuck is already in progress/
    );
    assert.equal(calls.some(args => args[1] === 'start' || args[1] === 'run'), false);
});

test('a new container that exits during startup is reported with its logs, then removed', async () => {
    const service = buildDockerService({ ...BASE, id: 'crashes' });
    const { cockpit, calls, current } = fakeDocker({ becomeRunning: false });
    await assert.rejects(
        startDockerLauncher(cockpit, service, 'mini-pc.local'),
        /Docker container exited after creation: started \| fatal: missing config/
    );
    assert.equal(current.state, 'missing');
    const logsCall = calls.findIndex(args => args[0] === 'bash' && args[4].includes('docker logs'));
    const removeCall = calls.findIndex(args => args[1] === 'rm');
    assert.ok(logsCall !== -1 && logsCall < removeCall, 'logs must be read before the container is removed');
});

test('removeDockerLauncher removes existing container', async () => {
    const { cockpit, calls } = fakeDocker({ state: 'running' });
    const service = buildDockerService({ ...BASE, id: 'remove-test' });
    await removeDockerLauncher(cockpit, service);
    assert.ok(calls.some(args => args[1] === 'rm'));
});

test('removeDockerLauncher does nothing for missing container', async () => {
    const { cockpit, calls } = fakeDocker({ state: 'missing' });
    const service = buildDockerService({ ...BASE, id: 'remove-missing' });
    await removeDockerLauncher(cockpit, service);
    assert.equal(calls.some(args => args[1] === 'rm'), false);
});
