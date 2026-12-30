// Read aggregate CPU counters from Linux /proc/stat. Values are jiffies
// and are intentionally kept as integers until a delta is calculated.
export function parseProcStat(text) {
    if (typeof text !== 'string')
        return null;
    const line = text.split('\n').find(entry => /^cpu\s/.test(entry));
    if (!line)
        return null;
    const fields = line.trim().split(/\s+/).slice(1);
    if (fields.length < 4)
        return null;
    const counters = fields.slice(0, 8).map(value => {
        if (!/^\d+$/.test(value))
            return NaN;
        const number = Number(value);
        return Number.isSafeInteger(number) ? number : NaN;
    });
    if (counters.some(value => !Number.isSafeInteger(value)))
        return null;
    // guest and guest_nice (fields 9–10) are already included in user/nice;
    // excluding them avoids double-counting CPU time.
    const total = counters.reduce((sum, value) => sum + value, 0);
    const idle = counters[3] + (counters[4] ?? 0);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(idle) || idle > total)
        return null;
    return { counters, total, idle };
}

export function calculateCpuUsage(previous, current) {
    if (!previous)
        return { state: 'baseline', utilization: null };
    if (!current || !Array.isArray(previous.counters) || !Array.isArray(current.counters) ||
        previous.counters.length !== current.counters.length)
        return { state: 'error', error: 'Invalid CPU counter sample.' };

    const deltas = current.counters.map((value, index) => value - previous.counters[index]);
    if (deltas.some(value => !Number.isSafeInteger(value) || value < 0))
        return { state: 'error', error: 'CPU counters reset or moved backwards.' };

    const totalDelta = deltas.reduce((sum, value) => sum + value, 0);
    const idleDelta = deltas[3] + (deltas[4] ?? 0);
    if (!Number.isSafeInteger(totalDelta) || !Number.isSafeInteger(idleDelta) || idleDelta > totalDelta)
        return { state: 'error', error: 'Invalid CPU counter delta.' };
    if (totalDelta === 0)
        return { state: 'unavailable', error: 'No CPU counter progress between samples.' };

    const utilization = ((totalDelta - idleDelta) / totalDelta) * 100;
    if (!Number.isFinite(utilization) || utilization < 0 || utilization > 100)
        return { state: 'error', error: 'Calculated CPU utilization is outside 0–100%.' };
    return { state: 'ok', utilization };
}

export async function readCpuStatus(cockpit, previousSample = null) {
    try {
        if (!cockpit || typeof cockpit.spawn !== 'function')
            throw new Error('Cockpit host telemetry API is unavailable.');
        const text = await cockpit.spawn(['head', '-n', '1', '/proc/stat'], { err: 'ignore' });
        const sample = parseProcStat(text);
        if (!sample)
            return { state: 'error', error: 'Could not parse /proc/stat.', sampledAt: Date.now() };
        return { ...calculateCpuUsage(previousSample, sample), sample, sampledAt: Date.now() };
    } catch (error) {
        return { state: 'error', error: error?.message || 'Could not read /proc/stat.', sampledAt: Date.now() };
    }
}
