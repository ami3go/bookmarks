import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { serviceEndpoints } from './bookmarks.js';
import { checkServiceStatuses, summarizeServiceStatuses } from './service-status.js';

export function serviceStatusKey(service) {
    return service.id ? `id:${service.id}` : `legacy-index:${service.sourceIndex}`;
}

export function statusLabel(status) {
    if (status?.state === 'online')
        return status.endpointLabel && status.endpointLabel !== 'Primary'
            ? `Online · ${status.endpointLabel}`
            : 'Online';
    if (status?.state === 'offline')
        return 'Offline';
    return 'Unknown';
}

export function useServiceStatuses(services, hostname = window.location.hostname) {
    const [statuses, setStatuses] = useState({});
    const [refreshing, setRefreshing] = useState(false);

    // `services` is a new array after every configuration write, including
    // favorites, reordering and renames. Rebuild the entries from a signature of
    // only what is probed, so the probes below re-run only when that changes.
    const signature = useMemo(() => JSON.stringify(services
        .map((service, index) => ({
            key: serviceStatusKey({ ...service, sourceIndex: index }),
            enabled: service.statusCheck !== false,
            endpoints: serviceEndpoints(service, hostname),
        }))
        .sort((left, right) => left.key.localeCompare(right.key))), [services, hostname]);
    const entries = useMemo(() => JSON.parse(signature), [signature]);

    // Checks are numbered, automatic and manual alike. Only the latest one may
    // update the statuses and the refreshing flag, so a slow check cannot
    // overwrite a newer result or clear "Checking…" while another still runs.
    const latestCheck = useRef(0);
    const runCheck = useCallback(async probeEntries => {
        const check = ++latestCheck.current;
        setRefreshing(true);
        try {
            const result = await checkServiceStatuses(window.cockpit, probeEntries);
            if (check === latestCheck.current)
                setStatuses(result);
        } finally {
            if (check === latestCheck.current)
                setRefreshing(false);
        }
    }, []);

    const refresh = () => runCheck(entries);

    useEffect(() => {
        runCheck(entries);
        // Invalidate the running check when the entries change or on unmount.
        return () => { latestCheck.current += 1; };
    }, [entries, runCheck]);

    return {
        statuses,
        refreshing,
        refresh,
        summary: summarizeServiceStatuses(entries, statuses),
    };
}
