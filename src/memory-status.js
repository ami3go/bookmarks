// Read-only host memory usage from /proc/meminfo. The kernel reports these
// fields in kB units (1024 bytes); values are converted to bytes here.
const KIB = 1024;

// All four fields are always present on Linux. Anything else is treated as
// malformed input so the indicator hides instead of showing wrong numbers.
const REQUIRED_FIELDS = ['MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'];

export function parseMeminfo(text) {
    if (typeof text !== 'string' || text.length === 0)
        return null;

    const fields = {};
    for (const line of text.split('\n')) {
        const match = /^([A-Za-z0-9_]+):\s+(\d+)\s+kB\s*$/.exec(line);
        if (match)
            fields[match[1]] = Number(match[2]);
    }

    for (const name of REQUIRED_FIELDS) {
        if (!Number.isSafeInteger(fields[name]) || fields[name] < 0)
            return null;
    }

    const { MemTotal, MemAvailable, SwapTotal, SwapFree } = fields;
    // A zero RAM total or "available" above total is malformed, and negative
    // usage would render as a nonsensical bar.
    if (MemTotal === 0 || MemAvailable > MemTotal || SwapFree > SwapTotal)
        return null;

    return {
        ramTotal: MemTotal * KIB,
        // MemAvailable estimates what can be given to applications without
        // swapping; MemFree would count reclaimable cache as used.
        ramUsed: (MemTotal - MemAvailable) * KIB,
        swapTotal: SwapTotal * KIB,
        swapUsed: (SwapTotal - SwapFree) * KIB,
    };
}

export async function readMemoryStatus(cockpit) {
    try {
        const text = await cockpit.spawn(['cat', '/proc/meminfo'], { err: 'ignore' });
        return parseMeminfo(text);
    } catch (_) {
        return null;
    }
}