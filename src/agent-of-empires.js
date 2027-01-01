import { AGENT_OF_EMPIRES_DEFAULT_PORT, suggestAgentOfEmpiresPort } from './application-launcher-ports.js';
import { hostLooksLikeIp, isLoopbackHost, isLoopbackOrWildcardHost, stripHostBrackets } from './host-address.js';
import { cleanLauncherText, resolveExecutablePath, sleep } from './launcher-runtime.js';
import { parseListeningTcpPorts } from './tcp-ports.js';

function commandBasename(value) {
    return cleanLauncherText(value).split('/').pop()?.toLowerCase() || '';
}

// Arguments are stored one per line, but a user can type flags on the same line
// as the subcommand ("serve --dangerously-allow-plaintext-remote"). The native
// AoE start builds its own argv, so match the subcommand by its first token;
// otherwise such a launcher falls into the generic systemd path, which passes
// the joined line as one invalid argv element and never starts the daemon.
function firstArgumentToken(value) {
    return cleanLauncherText(value).split(/\s+/)[0] || '';
}

function launcher(service) {
    return service?.applicationLauncher || {};
}

export function isAgentOfEmpiresService(service) {
    if (service?.type !== 'application-launcher')
        return false;
    if (service?.integration === 'agent-of-empires')
        return true;

    const app = launcher(service);
    const args = Array.isArray(app.args) ? app.args : [];
    const urlArgs = Array.isArray(app.urlArgs) ? app.urlArgs : [];
    return commandBasename(app.command) === 'aoe'
        && firstArgumentToken(args[0]) === 'serve'
        && commandBasename(app.urlCommand || app.command) === 'aoe'
        && firstArgumentToken(urlArgs[0]) === 'url';
}

async function aoeExecutable(cockpit, service) {
    return resolveExecutablePath(cockpit, launcher(service).command || 'aoe');
}

function extractFirstUrl(output) {
    const match = String(output || '').match(/https?:\/\/[^\s]+/i);
    if (!match)
        return null;
    try {
        return new URL(match[0].replace(/[),.;]+$/, '')).toString();
    } catch (_) {
        return null;
    }
}

export function rewriteAgentOfEmpiresUrl(value, hostname) {
    const parsed = new URL(value);
    if (!isLoopbackOrWildcardHost(parsed.hostname))
        return parsed.toString();

    const host = stripHostBrackets(hostname);
    if (host)
        parsed.hostname = host.includes(':') ? `[${host}]` : host;
    return parsed.toString();
}

async function readUrl(cockpit, executable, hostname) {
    try {
        const output = await cockpit.spawn([executable, 'url'], { err: 'ignore' });
        const url = extractFirstUrl(output);
        return url ? rewriteAgentOfEmpiresUrl(url, hostname) : null;
    } catch (_) {
        return null;
    }
}

async function aoeRunningWithExecutable(cockpit, executable) {
    try {
        await cockpit.spawn([executable, 'serve', '--status'], { err: 'ignore' });
        return true;
    } catch (_) {
        return false;
    }
}

// Cockpit starts commands with a bare system PATH. Put the folder `aoe` lives in
// first so the daemon finds the same agent CLIs (for example `claude`) the user
// installed next to it, not an older copy in /usr/local/bin.
function daemonPath(executable) {
    const dir = String(executable || '').includes('/') ? String(executable).replace(/\/[^/]*$/, '') : '';
    const base = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    return `PATH=${dir ? `${dir}:` : ''}${base}`;
}

// A saved port can be taken by something else after the launcher was created
// (for example a Docker container publishing it). Starting on it would fail with
// "Address already in use", so fall back to AoE's native port, then the
// managed range. `aoe url` reports the real port, so the opened URL stays right.
async function usablePort(cockpit, configuredPort) {
    let listening;
    try {
        listening = parseListeningTcpPorts(await cockpit.spawn(['ss', '-H', '-ltn'], { err: 'ignore' }));
    } catch (_) {
        return configuredPort;
    }
    if (!Number.isInteger(configuredPort) || configuredPort <= 0 || !listening.has(configuredPort))
        return configuredPort;
    return suggestAgentOfEmpiresPort([], listening) ?? configuredPort;
}

async function waitForUrl(cockpit, executable, hostname, attempts) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        const url = await readUrl(cockpit, executable, hostname);
        if (url)
            return url;
        if (attempt + 1 < attempts)
            await sleep(500);
    }
    return null;
}

export async function agentOfEmpiresRunning(cockpit, service) {
    if (!cockpit?.spawn)
        return false;
    try {
        const executable = await aoeExecutable(cockpit, service);
        return aoeRunningWithExecutable(cockpit, executable);
    } catch (_) {
        return false;
    }
}

export async function startAgentOfEmpires(cockpit, service, hostname = '') {
    if (!cockpit?.spawn)
        throw new Error('Cockpit command execution is unavailable.');

    const executable = await aoeExecutable(cockpit, service);
    const app = launcher(service);
    const timeoutSeconds = Number(app.startupTimeoutSeconds);
    const attempts = Math.max(1, Math.ceil((Number.isFinite(timeoutSeconds) ? timeoutSeconds : 20) * 2));

    // The AoE daemon owns its own lifecycle. Always ask it whether it is
    // running before considering a new start; a transient `aoe url` failure
    // must never turn into a second daemon start and a misleading port-8080
    // conflict.
    if (await aoeRunningWithExecutable(cockpit, executable)) {
        const existingUrl = await waitForUrl(cockpit, executable, hostname, attempts);
        if (existingUrl)
            return { reused: true, url: existingUrl };
        throw new Error('Agent of Empires is running but "aoe url" did not return a usable token URL.');
    }

    const configuredPort = await usablePort(cockpit, Number(app.port));
    const bindHost = app.bindHost || '0.0.0.0';
    const args = ['serve', '--host', bindHost, '--daemon'];
    // Trusted-LAN use: without this AoE answers plain-HTTP requests from other
    // machines with 426. The auth token is still required.
    if (!isLoopbackHost(bindHost))
        args.push('--dangerously-allow-plaintext-remote');
    if (Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort !== AGENT_OF_EMPIRES_DEFAULT_PORT)
        args.push('--port', String(configuredPort));

    const browserHost = stripHostBrackets(hostname);
    if (browserHost && browserHost !== 'localhost' && !hostLooksLikeIp(browserHost))
        args.push('--allowed-host', browserHost);

    await cockpit.spawn([executable, ...args], { err: 'message', environ: [daemonPath(executable)] });

    const url = await waitForUrl(cockpit, executable, hostname, attempts);
    if (url)
        return { reused: false, url };

    throw new Error('Agent of Empires started but did not publish a usable token URL through "aoe url".');
}

export async function stopAgentOfEmpires(cockpit, service) {
    if (!cockpit?.spawn)
        throw new Error('Cockpit command execution is unavailable.');
    const executable = await aoeExecutable(cockpit, service);
    if (!await aoeRunningWithExecutable(cockpit, executable))
        return;
    await cockpit.spawn([executable, 'serve', '--stop'], { err: 'message' });
}
