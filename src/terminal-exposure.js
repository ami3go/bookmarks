import { isNetworkExposedAddress } from './host-address.js';
import {
    TERMINAL_LAUNCHER_TYPE,
    normalizeTerminalLauncher,
    resolveListenAddress,
    terminalProviderLabel,
} from './terminal-launcher.js';

export const TERMINAL_EXPOSURE_ACK_KEY = 'cockpit-bookmarks:terminal-exposure-acknowledged';
const MAX_REMEMBERED_ACKNOWLEDGEMENTS = 200;

function browserStorage() {
    try {
        return window.localStorage;
    } catch (_) {
        // Storage can be blocked entirely; the confirmation is then asked every time.
        return undefined;
    }
}

// What starting a terminal launcher exposes on this page: `{host}` is expanded
// the way it will be at start time, so a launcher on a page opened through
// localhost is not reported as network-facing. Launchers are always writable.
export function terminalExposure(service, hostname) {
    if (service?.type !== TERMINAL_LAUNCHER_TYPE)
        return null;

    const launcher = normalizeTerminalLauncher(service.gottyLauncher);
    const address = resolveListenAddress(launcher.address, hostname);
    return {
        provider: launcher.provider,
        providerLabel: terminalProviderLabel(launcher.provider),
        address,
        port: launcher.port,
        exposed: isNetworkExposedAddress(address),
        autoStopMinutes: launcher.autoStopMinutes,
    };
}

// The acknowledgement covers one exposure: another id, provider, address or port asks again.
function exposureSignature(service, exposure) {
    return [service.id, exposure.provider, exposure.address, exposure.port].join('|');
}

function acknowledgedExposures(storage) {
    try {
        const parsed = JSON.parse(storage?.getItem(TERMINAL_EXPOSURE_ACK_KEY) || '[]');
        return new Set(Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : []);
    } catch (_) {
        return new Set();
    }
}

export function needsExposureAcknowledgement(service, hostname, storage = browserStorage()) {
    const exposure = terminalExposure(service, hostname);
    return Boolean(exposure?.exposed) && !acknowledgedExposures(storage).has(exposureSignature(service, exposure));
}

export function rememberExposureAcknowledgement(service, hostname, storage = browserStorage()) {
    const exposure = terminalExposure(service, hostname);
    if (!exposure?.exposed)
        return;

    const acknowledged = acknowledgedExposures(storage);
    acknowledged.add(exposureSignature(service, exposure));
    try {
        storage.setItem(TERMINAL_EXPOSURE_ACK_KEY, JSON.stringify([...acknowledged].slice(-MAX_REMEMBERED_ACKNOWLEDGEMENTS)));
    } catch (_) {
        // Without storage the confirmation is simply asked again next time.
    }
}
