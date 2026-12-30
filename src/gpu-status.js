const MAX_GPU_DEVICES = 8;
const MAX_DISCOVERY_OUTPUT = 4096;

function validPercent(value) {
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))
        return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
}

function parseCsvLine(line) {
    const fields = [];
    let field = '';
    let quoted = false;
    for (let index = 0; index < line.length; index++) {
        const character = line[index];
        if (character === '"') {
            if (quoted && line[index + 1] === '"') {
                field += '"';
                index++;
            } else {
                quoted = !quoted;
            }
        } else if (character === ',' && !quoted) {
            fields.push(field.trim());
            field = '';
        } else {
            field += character;
        }
    }
    if (quoted)
        return null;
    fields.push(field.trim());
    return fields;
}

export function parseNvidiaSmi(text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_DISCOVERY_OUTPUT)
        return null;
    const lines = text.trim().split(/\r?\n/);
    if (!lines.length || lines.length > MAX_GPU_DEVICES)
        return null;
    const devices = [];
    for (const line of lines) {
        const fields = parseCsvLine(line);
        if (!fields || fields.length !== 5 || !/^\d+$/.test(fields[0]) || !fields[1])
            return null;
        const utilization = validPercent(fields[2]);
        const memoryUsed = /^\d+(?:\.\d+)?$/.test(fields[3]) ? Number(fields[3]) : null;
        const memoryTotal = /^\d+(?:\.\d+)?$/.test(fields[4]) ? Number(fields[4]) : null;
        const memory = memoryUsed !== null && memoryTotal !== null &&
            Number.isFinite(memoryUsed) && Number.isFinite(memoryTotal) && memoryTotal > 0 &&
            memoryUsed >= 0 && memoryUsed <= memoryTotal
            ? { usedMiB: memoryUsed, totalMiB: memoryTotal }
            : null;
        devices.push({
            id: 'nvidia-' + fields[0],
            name: fields[1],
            provider: 'NVIDIA',
            utilization,
            memory,
            state: utilization === null ? 'error' : 'ok',
        });
    }
    return devices;
}

export function parseAmdGpuBusyPercent(text, identity = 'AMD GPU') {
    if (typeof text !== 'string' || !/^\s*\d+\s*$/.test(text))
        return null;
    const utilization = validPercent(text.trim());
    return utilization === null ? null : {
        id: identity,
        name: identity,
        provider: 'AMDGPU',
        utilization,
        memory: null,
        state: 'ok',
    };
}

async function spawnText(cockpit, args, limit = MAX_DISCOVERY_OUTPUT) {
    const process = cockpit.spawn(args, { err: 'ignore' });
    // Cockpit's process stream lets us stop a noisy helper before buffering an
    // unbounded result. Promise-only mocks retain the same post-read guard.
    if (!process || typeof process.stream !== 'function') {
        const output = await process;
        if (typeof output !== 'string' || output.length > limit)
            throw new Error('GPU telemetry command output exceeded its limit.');
        return output;
    }

    let output = '';
    let exceeded = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        process.close('terminated');
    }, 3000);
    process.stream(chunk => {
        if (typeof chunk !== 'string' || output.length + chunk.length > limit) {
            exceeded = true;
            process.close('terminated');
            return typeof chunk === 'string' ? chunk.length : 0;
        }
        output += chunk;
        return chunk.length;
    });
    try {
        await process;
    } catch (error) {
        if (!exceeded && !timedOut)
            throw error;
    } finally {
        clearTimeout(timeout);
    }
    if (exceeded)
        throw new Error('GPU telemetry command output exceeded its limit.');
    if (timedOut)
        throw new Error('GPU telemetry command timed out.');
    return output;
}

async function readAmdGpuDevices(cockpit) {
    // Never follow symlinks recursively here: sysfs links back to its own
    // parents, and find exits with an error on such loops. List the cards first,
    // then look directly inside each card's device directory. Searching from
    // /sys/class also succeeds on hosts that have no DRM subsystem at all.
    const cardList = await spawnText(cockpit, [
        'find', '/sys/class', '-maxdepth', '2',
        '-path', '/sys/class/drm/card[0-9]*', '!', '-name', '*-*', '-print',
    ]);
    const cards = cardList.split(/\r?\n/).filter(path => /^\/sys\/class\/drm\/card\d+$/.test(path));
    if (!cards.length)
        return [];
    const output = await spawnText(cockpit, [
        'find', ...cards.map(card => card + '/device/'),
        '-maxdepth', '1', '-name', 'gpu_busy_percent', '-print',
    ]);
    if (typeof output !== 'string' || output.length > MAX_DISCOVERY_OUTPUT)
        throw new Error('AMDGPU discovery output was invalid or exceeded its limit.');
    const paths = [...new Set(output.split(/\r?\n/).filter(path =>
        /^\/sys\/class\/drm\/card\d+\/device\/gpu_busy_percent$/.test(path)
    ))];
    if (paths.length > MAX_GPU_DEVICES)
        throw new Error('AMDGPU discovery found more devices than the supported safety limit.');
    const devices = [];
    for (const busyPath of paths) {
        const devicePath = busyPath.slice(0, -'gpu_busy_percent'.length);
        try {
            const telemetry = await spawnText(cockpit, ['cat', devicePath + 'vendor', busyPath], 128);
            const [vendor, busy] = telemetry.trim().split(/\r?\n/);
            if (String(vendor).trim().toLowerCase() !== '0x1002')
                continue;
            const card = /\/(card\d+)\/device\/$/.exec(devicePath)?.[1] || 'AMD GPU';
            const device = parseAmdGpuBusyPercent(busy, card);
            devices.push(device || {
                id: card, name: card, provider: 'AMDGPU', utilization: null, memory: null, state: 'error',
            });
        } catch (_) {
            devices.push({
                id: devicePath,
                name: devicePath.split('/').filter(Boolean).slice(-2, -1)[0] || 'AMD GPU',
                provider: 'AMDGPU',
                utilization: null,
                memory: null,
                state: 'error',
            });
        }
    }
    return devices;
}

async function readNvidiaGpuDevices(cockpit) {
    const output = await spawnText(cockpit, [
        'nvidia-smi',
        '--query-gpu=index,name,utilization.gpu,memory.used,memory.total',
        '--format=csv,noheader,nounits',
    ]);
    const devices = parseNvidiaSmi(output);
    if (!devices)
        throw new Error('nvidia-smi returned invalid or unsupported telemetry.');
    return devices;
}

export async function readGpuStatus(cockpit) {
    if (!cockpit || typeof cockpit.spawn !== 'function')
        return { state: 'unavailable', devices: [], error: 'Cockpit host telemetry API is unavailable.', sampledAt: Date.now() };

    const [amdResult, nvidiaResult] = await Promise.allSettled([
        readAmdGpuDevices(cockpit),
        readNvidiaGpuDevices(cockpit),
    ]);
    const devices = [];
    const errors = [];
    // A host without nvidia-smi simply has no NVIDIA provider; that is not an error.
    const nvidiaFailure = nvidiaResult.status === 'rejected' ? nvidiaResult.reason : null;
    const nvidiaToolMissing = nvidiaFailure && (
        nvidiaFailure.problem === 'not-found' ||
        /command not found|executable not found|no such file/i.test(nvidiaFailure.message || '')
    );
    if (amdResult.status === 'fulfilled')
        devices.push(...amdResult.value);
    else
        errors.push('AMDGPU sysfs telemetry could not be read.');
    if (nvidiaResult.status === 'fulfilled')
        devices.push(...nvidiaResult.value);
    else if (!nvidiaToolMissing)
        errors.push('NVIDIA telemetry could not be read.');

    if (devices.some(device => device.state === 'ok'))
        return { state: 'ok', devices, error: errors.length ? errors.join(' ') : null, sampledAt: Date.now() };
    if (devices.length)
        return { state: 'error', devices, error: errors.join(' ') || 'GPU devices were found but readings were invalid.', sampledAt: Date.now() };
    if (amdResult.status === 'fulfilled' && nvidiaToolMissing)
        return { state: 'unsupported', devices: [], error: 'No supported GPU telemetry provider was detected. Intel GPU utilization is not currently implemented.', sampledAt: Date.now() };
    if (nvidiaFailure && /returned invalid|output exceeded its limit/i.test(nvidiaFailure.message || ''))
        return { state: 'error', devices: [], error: nvidiaFailure.message, sampledAt: Date.now() };
    return { state: 'unavailable', devices: [], error: errors.join(' ') || 'GPU telemetry is unavailable.', sampledAt: Date.now() };
}
