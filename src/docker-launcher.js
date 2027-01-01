import { newBookmarkId } from './bookmarks.js';
import { stripHostBrackets } from './host-address.js';
import {
    cleanLauncherId,
    cleanLauncherText,
    formatArgumentLines,
    parseArgumentLines,
    sleep,
    tcpPortListening,
} from './launcher-runtime.js';

export const DOCKER_LAUNCHER_TYPE = 'docker-launcher';
export const DOCKER_DEFAULT_CONTAINER_PORT = 80;

export const DEFAULT_DOCKER_LAUNCHER = {
    containerName: '',
    image: '',
    // Each entry is { host, container, protocol }. The first host port is
    // used as the browser port for the bookmark URL.
    ports: [],
    volumes: [],
    environment: [],
    command: [],
    bindAddress: '0.0.0.0',
    urlScheme: 'http',
    urlPath: '/',
    // 0 means no automatic stop. The UI presents this as infinity.
    autoStopMinutes: 0,
    startupTimeoutSeconds: 20,
};

const PROTOCOLS = new Set(['tcp', 'udp', 'sctp']);

function normalizeScheme(value) {
    return String(value || '').trim().toLowerCase() === 'https' ? 'https' : 'http';
}

function normalizeProtocol(value) {
    const protocol = String(value || 'tcp').trim().toLowerCase();
    return PROTOCOLS.has(protocol) ? protocol : 'tcp';
}

function numberOrNaN(value) {
    const number = Number(value);
    return Number.isInteger(number) ? number : Number.NaN;
}

export function parseDockerPorts(value) {
    if (Array.isArray(value) && value.every(entry => entry && typeof entry === 'object')) {
        return value.map(entry => ({
            host: numberOrNaN(entry.host),
            container: numberOrNaN(entry.container),
            protocol: normalizeProtocol(entry.protocol),
        }));
    }

    return parseArgumentLines(value).map(line => {
        const [address, protocol] = String(line).split('/');
        const parts = String(address || '').split(':');
        return {
            host: numberOrNaN(parts[0]),
            container: numberOrNaN(parts[1]),
            protocol: normalizeProtocol(protocol),
        };
    });
}

export function formatDockerPorts(value) {
    return parseDockerPorts(value)
        .map(port => {
            if (!Number.isInteger(port.host) || !Number.isInteger(port.container))
                return '';
            const suffix = port.protocol !== 'tcp' ? `/${port.protocol}` : '';
            return `${port.host}:${port.container}${suffix}`;
        })
        .filter(Boolean)
        .join('\n');
}

export function normalizeDockerLauncher(value = {}) {
    const autoStopMinutes = Number(value.autoStopMinutes);
    const startupTimeoutSeconds = Number(value.startupTimeoutSeconds);
    const urlPath = cleanLauncherText(value.urlPath);
    return {
        containerName: cleanLauncherText(value.containerName),
        image: cleanLauncherText(value.image),
        ports: parseDockerPorts(value.ports),
        volumes: parseArgumentLines(value.volumes),
        environment: parseArgumentLines(value.environment),
        command: parseArgumentLines(value.command),
        bindAddress: cleanLauncherText(value.bindAddress) || DEFAULT_DOCKER_LAUNCHER.bindAddress,
        urlScheme: normalizeScheme(value.urlScheme),
        urlPath: urlPath && urlPath !== '/' ? (urlPath.startsWith('/') ? urlPath : `/${urlPath}`) : '/',
        autoStopMinutes: Number.isInteger(autoStopMinutes) && autoStopMinutes >= 0
            ? autoStopMinutes
            : DEFAULT_DOCKER_LAUNCHER.autoStopMinutes,
        startupTimeoutSeconds: Number.isFinite(startupTimeoutSeconds)
            ? startupTimeoutSeconds
            : DEFAULT_DOCKER_LAUNCHER.startupTimeoutSeconds,
    };
}

export function dockerDraft(service = null, suggestedPort = null) {
    const launcher = normalizeDockerLauncher(service?.dockerLauncher || {
        ...DEFAULT_DOCKER_LAUNCHER,
        ports: suggestedPort
            ? [{ host: suggestedPort, container: DOCKER_DEFAULT_CONTAINER_PORT, protocol: 'tcp' }]
            : [],
    });
    return {
        id: service?.id || '',
        name: String(service?.name || ''),
        containerName: launcher.containerName,
        image: launcher.image,
        ports: formatDockerPorts(launcher.ports),
        volumes: launcher.volumes.join('\n'),
        environment: launcher.environment.join('\n'),
        command: formatArgumentLines(launcher.command),
        bindAddress: launcher.bindAddress,
        urlScheme: launcher.urlScheme,
        urlPath: launcher.urlPath,
        autoStopMinutes: String(launcher.autoStopMinutes),
        startupTimeoutSeconds: String(launcher.startupTimeoutSeconds),
        group: String(service?.group || 'Applications'),
        icon: String(service?.icon || '🐳'),
        accent: String(service?.accent || 'blue'),
    };
}

function browserPort(launcher) {
    return launcher.ports.find(port => Number.isInteger(port.host) && port.host > 0)?.host || 0;
}

export function dockerUrl(launcher) {
    const normalized = normalizeDockerLauncher(launcher);
    return `${normalized.urlScheme}://{host}:${browserPort(normalized)}${normalized.urlPath || '/'}`;
}

export function dockerContainerName(service) {
    const launcher = normalizeDockerLauncher(service?.dockerLauncher);
    if (launcher.containerName)
        return launcher.containerName;
    return `cockpit-bookmarks-${cleanLauncherId(service?.id)}`;
}

export function validateDockerDraft(draft) {
    const errors = {};
    const launcher = normalizeDockerLauncher({
        containerName: draft.containerName,
        image: draft.image,
        ports: draft.ports,
        volumes: draft.volumes,
        environment: draft.environment,
        command: draft.command,
        bindAddress: draft.bindAddress,
        urlScheme: draft.urlScheme,
        urlPath: draft.urlPath,
        autoStopMinutes: draft.autoStopMinutes,
        startupTimeoutSeconds: draft.startupTimeoutSeconds,
    });
    const autoStopMinutes = Number(draft.autoStopMinutes);
    const startupTimeoutSeconds = Number(draft.startupTimeoutSeconds);

    if (!cleanLauncherText(draft.name))
        errors.name = 'Name is required.';

    if (!launcher.image)
        errors.image = 'A container image is required, for example nginx:latest.';
    else if (/\s/.test(launcher.image) || launcher.image.startsWith('-'))
        errors.image = 'Use a single image reference without spaces or a leading dash.';

    if (launcher.containerName && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(launcher.containerName))
        errors.containerName = 'Container names may contain letters, digits, dots, underscores, and hyphens, and must start with a letter or digit.';

    if (!launcher.ports.length) {
        errors.ports = 'Add at least one published port, for example 47300:80.';
    } else {
        const invalid = launcher.ports.find(port =>
            !Number.isInteger(port.host) || port.host < 1 || port.host > 65535 ||
            !Number.isInteger(port.container) || port.container < 1 || port.container > 65535);
        if (invalid)
            errors.ports = 'Each port mapping must be hostPort:containerPort[/protocol] using ports from 1 to 65535.';
        else {
            const seen = new Set();
            const duplicate = launcher.ports.find(port => {
                const key = `${port.host}/${port.protocol}`;
                if (seen.has(key))
                    return true;
                seen.add(key);
                return false;
            });
            if (duplicate)
                errors.ports = 'Two mappings publish the same host port. Use a unique host port for each mapping.';
        }
    }

    const invalidVolume = launcher.volumes.find(volume => !volume.includes(':'));
    if (invalidVolume)
        errors.volumes = 'Each volume must be source:target, optionally followed by :ro or :rw.';

    const invalidEnvironment = launcher.environment.find(entry => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(entry));
    if (invalidEnvironment)
        errors.environment = 'Each environment entry must use KEY=VALUE with a valid variable name.';

    if (!launcher.bindAddress || /[\s/]/.test(launcher.bindAddress))
        errors.bindAddress = 'Use a bind address such as 0.0.0.0, 127.0.0.1, ::, or ::1.';

    if (!['http', 'https'].includes(launcher.urlScheme))
        errors.urlScheme = 'Choose http or https.';

    if (!Number.isInteger(autoStopMinutes) || autoStopMinutes < 0 || autoStopMinutes > 1440)
        errors.autoStopMinutes = 'Choose no timeout or an auto-stop value from 1 to 1440 minutes.';

    if (!Number.isInteger(startupTimeoutSeconds) || startupTimeoutSeconds < 3 || startupTimeoutSeconds > 120)
        errors.startupTimeoutSeconds = 'Startup timeout must be between 3 and 120 seconds.';

    return errors;
}

function tagsForDocker(original, image) {
    const tags = Array.isArray(original?.tags) ? original.tags : [];
    const imageTags = cleanLauncherText(image).split('/').pop()?.split(':')[0]?.toLowerCase();
    return [...new Set([...tags, 'docker', 'launcher', 'application', ...(imageTags ? [imageTags] : [])])];
}

export function buildDockerService(draft, original = null) {
    const id = cleanLauncherId(original?.id || draft.id || newBookmarkId());
    const launcher = normalizeDockerLauncher({
        containerName: draft.containerName,
        image: draft.image,
        ports: draft.ports,
        volumes: draft.volumes,
        environment: draft.environment,
        command: draft.command,
        bindAddress: draft.bindAddress,
        urlScheme: draft.urlScheme,
        urlPath: draft.urlPath,
        autoStopMinutes: draft.autoStopMinutes,
        startupTimeoutSeconds: draft.startupTimeoutSeconds,
    });
    if (!launcher.containerName)
        launcher.containerName = `cockpit-bookmarks-${id}`;

    const service = {
        ...(original || {}),
        id,
        type: DOCKER_LAUNCHER_TYPE,
        integration: 'docker',
        name: cleanLauncherText(draft.name),
        url: dockerUrl(launcher),
        description: `Docker container: ${launcher.image}`,
        group: cleanLauncherText(draft.group) || 'Applications',
        icon: cleanLauncherText(draft.icon) || '🐳',
        accent: cleanLauncherText(draft.accent) || 'blue',
        tags: tagsForDocker(original, launcher.image),
        dockerLauncher: launcher,
    };
    delete service.openMode;
    delete service.endpoints;
    delete service.statusCheck;
    return service;
}

export function dockerPublishSpec(port, bindAddress) {
    let host = cleanLauncherText(bindAddress) || DEFAULT_DOCKER_LAUNCHER.bindAddress;
    if (host.includes(':'))
        host = `[${stripHostBrackets(host)}]`;
    const suffix = port.protocol !== 'tcp' ? `/${port.protocol}` : '';
    return `${host}:${port.host}:${port.container}${suffix}`;
}

export const DOCKER_CONFIG_LABEL = 'io.github.ami3go.cockpit-bookmarks.config';

// 64-bit string hash (cyrb53 construction). It only detects configuration
// changes; it is not a security boundary.
function stringFingerprint(text) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

function dockerRunSpec(service) {
    const launcher = normalizeDockerLauncher(service?.dockerLauncher);
    const options = ['--detach', '--name', dockerContainerName(service)];
    for (const port of launcher.ports)
        options.push('--publish', dockerPublishSpec(port, launcher.bindAddress));
    for (const volume of launcher.volumes)
        options.push('--volume', volume);
    for (const entry of launcher.environment)
        options.push('--env', entry);
    return { options, workload: [launcher.image, ...launcher.command] };
}

// Fingerprint of everything passed to `docker run`. It is stored as a
// container label so that an existing container created from a different
// configuration is recreated instead of being started with stale settings.
export function dockerConfigFingerprint(service) {
    const { options, workload } = dockerRunSpec(service);
    return stringFingerprint(JSON.stringify([...options, ...workload]));
}

export function buildDockerRunArguments(service) {
    const { options, workload } = dockerRunSpec(service);
    return [
        'docker', 'run', ...options,
        '--label', `${DOCKER_CONFIG_LABEL}=${dockerConfigFingerprint(service)}`,
        ...workload,
    ];
}

async function dockerContainerFingerprint(cockpit, containerName) {
    try {
        const output = await cockpit.spawn(
            ['docker', 'inspect', '--format', `{{index .Config.Labels "${DOCKER_CONFIG_LABEL}"}}`, containerName],
            { err: 'ignore' }
        );
        return cleanLauncherText(output);
    } catch (_) {
        return '';
    }
}

export async function dockerContainerState(cockpit, containerName) {
    if (!cockpit?.spawn || !containerName)
        return 'missing';
    try {
        const output = await cockpit.spawn(
            ['docker', 'inspect', '--format', '{{.State.Status}}', containerName],
            { err: 'ignore' }
        );
        const state = cleanLauncherText(output);
        return state || 'missing';
    } catch (_) {
        return 'missing';
    }
}

function stateIsRunning(state) {
    return state === 'running' || state === 'paused' || state === 'restarting';
}

async function waitForDockerState(cockpit, containerName, timeoutSeconds, sleepFn = sleep) {
    const attempts = Math.max(1, Math.ceil(timeoutSeconds * 2));
    let state = 'missing';
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        state = await dockerContainerState(cockpit, containerName);
        if (stateIsRunning(state) || state === 'exited' || state === 'dead')
            return state;
        if (attempt + 1 < attempts)
            await sleepFn(500);
    }
    return state;
}

// The last `maxBytes` bytes of UTF-8 text, starting at a character boundary.
function lastBytes(text, maxBytes) {
    const value = String(text || '');
    const bytes = new TextEncoder().encode(value);
    if (bytes.length <= maxBytes)
        return value;
    let start = bytes.length - maxBytes;
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80)
        start += 1;
    return new TextDecoder().decode(bytes.subarray(start));
}

// The last `lines` log lines, capped at `maxBytes` like systemd launcher
// output, so a chatty container cannot flood the output dialog. `tail -c`
// keeps the transfer small, but not every tail honours it on a pipe (the
// Ubuntu 26.04 runner's returned more), so the cap is enforced here too.
export async function readDockerLogs(cockpit, service, lines = 200, maxBytes = 65536) {
    const containerName = dockerContainerName(service);
    if (!cockpit?.spawn || !containerName)
        return '';
    const limit = Math.max(1, maxBytes);
    try {
        const output = await cockpit.spawn([
            'bash', '--noprofile', '--norc', '-c',
            'set -o pipefail; docker logs --tail "$1" "$2" 2>&1 | tail -c "$3"',
            '_', String(Math.max(1, lines)), containerName, String(limit),
        ], { err: 'out' });
        return lastBytes(output, limit);
    } catch (_) {
        return '';
    }
}

function stopTimerUnit(service) {
    return `cockpit-bookmarks-docker-stop-${cleanLauncherId(service?.id)}`;
}

async function cancelDockerAutoStop(cockpit, service) {
    try {
        await cockpit.spawn(['systemctl', '--user', 'stop', `${stopTimerUnit(service)}.timer`], { err: 'ignore' });
    } catch (_) {
        // The timer might not exist, or systemd user units may be unavailable.
    }
}

async function scheduleDockerAutoStop(cockpit, service, launcher) {
    if (!(launcher.autoStopMinutes > 0))
        return;
    const unit = stopTimerUnit(service);
    const containerName = dockerContainerName(service);
    try {
        await cockpit.spawn(['systemctl', '--user', 'stop', `${unit}.timer`], { err: 'ignore' });
    } catch (_) {
        // Ignore a missing previous timer.
    }
    try {
        await cockpit.spawn([
            'systemd-run', '--user',
            `--on-active=${Math.round(launcher.autoStopMinutes * 60)}`,
            `--unit=${unit}`,
            '--collect',
            '--quiet',
            'docker', 'stop', containerName,
        ], { err: 'ignore' });
    } catch (_) {
        // Auto-stop is best effort; manual Stop still works.
    }
}

export async function startDockerLauncher(cockpit, service, hostname = '') {
    if (!cockpit?.spawn)
        throw new Error('Cockpit command execution is unavailable.');
    if (service?.type !== DOCKER_LAUNCHER_TYPE)
        throw new Error('This bookmark is not a Docker application.');

    const launcher = normalizeDockerLauncher(service.dockerLauncher);
    const validation = validateDockerDraft({
        name: service.name,
        containerName: launcher.containerName,
        image: launcher.image,
        ports: formatDockerPorts(launcher.ports),
        volumes: launcher.volumes.join('\n'),
        environment: launcher.environment.join('\n'),
        command: formatArgumentLines(launcher.command),
        bindAddress: launcher.bindAddress,
        urlScheme: launcher.urlScheme,
        urlPath: launcher.urlPath,
        autoStopMinutes: launcher.autoStopMinutes,
        startupTimeoutSeconds: launcher.startupTimeoutSeconds,
    });
    if (Object.keys(validation).length)
        throw new Error(Object.values(validation)[0]);

    const containerName = dockerContainerName(service);
    let state = await dockerContainerState(cockpit, containerName);
    let created = false;

    // A container created from a different configuration (or by a release
    // that did not label containers) would keep its old bind address, volumes,
    // environment and command, so replace it instead of reusing it.
    if (state !== 'missing' && await dockerContainerFingerprint(cockpit, containerName) !== dockerConfigFingerprint(service)) {
        try {
            await cockpit.spawn(['docker', 'rm', '-f', containerName], { err: 'message' });
        } catch (error) {
            throw new Error(`Could not replace the outdated Docker container "${containerName}": ${String(error?.message || error || 'unknown error')}`);
        }
        state = 'missing';
    }

    if (stateIsRunning(state)) {
        await scheduleDockerAutoStop(cockpit, service, launcher);
        return { reused: true, created: false, url: rewriteDockerUrl(service, hostname) };
    }

    if (state === 'missing') {
        const port = browserPort(launcher);
        if (port && await tcpPortListening(cockpit, port))
            throw new Error(`TCP port ${port} is already in use by another service.`);
        try {
            await cockpit.spawn(buildDockerRunArguments(service), { err: 'message' });
        } catch (error) {
            const text = String(error?.message || error || '').trim();
            if (/permission denied/i.test(text))
                throw new Error('Docker permission denied. Add the Cockpit administrator to the docker group or grant equivalent access.');
            if (/no such image|pull access denied|unable to find image/i.test(text))
                throw new Error(`Docker could not use image "${launcher.image}". Check that the image exists or can be pulled.`);
            throw error;
        }
        created = true;
    } else {
        try {
            await cockpit.spawn(['docker', 'start', containerName], { err: 'message' });
        } catch (error) {
            throw new Error(`Could not start Docker container "${containerName}": ${String(error?.message || error || 'unknown error')}`);
        }
    }

    state = await waitForDockerState(cockpit, containerName, launcher.startupTimeoutSeconds);
    if (state === 'exited' || state === 'dead' || state === 'missing') {
        // Read the logs first: they explain the failure and disappear with
        // the container.
        const logs = String(await readDockerLogs(cockpit, service, 40) || '').trim().split(/\r?\n/).slice(-6).join(' | ');
        // If we just created a container and it failed to stay running, remove it
        if (created) {
            try {
                await cockpit.spawn(['docker', 'rm', '-f', containerName], { err: 'ignore' });
            } catch (e) {
                // Best effort - ignore errors when removing the failed container
            }
        }
        throw new Error(`Docker container ${created ? 'exited after creation' : 'did not stay running'}${logs ? `: ${logs}` : '.'}`);
    }

    await scheduleDockerAutoStop(cockpit, service, launcher);
    return { reused: false, created, url: rewriteDockerUrl(service, hostname) };
}

export function rewriteDockerUrl(service, hostname) {
    const launcher = normalizeDockerLauncher(service?.dockerLauncher);
    const port = browserPort(launcher);
    const rawHost = stripHostBrackets(hostname);
    const host = rawHost || '{host}';
    return `${launcher.urlScheme}://${host.includes(':') ? `[${host}]` : host}:${port}${launcher.urlPath || '/'}`;
}

export async function stopDockerLauncher(cockpit, service) {
    if (!cockpit?.spawn)
        throw new Error('Cockpit command execution is unavailable.');
    const containerName = dockerContainerName(service);
    const state = await dockerContainerState(cockpit, containerName);
    await cancelDockerAutoStop(cockpit, service);
    if (state === 'missing' || !stateIsRunning(state))
        return;
    try {
        await cockpit.spawn(['docker', 'stop', containerName], { err: 'message' });
    } catch (error) {
        const text = String(error?.message || error || '');
        if (!/(no such container|not running)/i.test(text))
            throw error;
    }
}

export async function removeDockerLauncher(cockpit, service) {
    if (!cockpit?.spawn)
        throw new Error('Cockpit command execution is unavailable.');
    const containerName = dockerContainerName(service);
    const state = await dockerContainerState(cockpit, containerName);
    if (state === 'missing')
        return;
    try {
        await cockpit.spawn(['docker', 'rm', '-f', containerName], { err: 'ignore' });
    } catch (error) {
        // Best effort - ignore errors when removing the container
    }
}
