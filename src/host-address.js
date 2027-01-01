// Matches a whole IPv4 loopback address, so a hostname such as
// `127.example.com` is not mistaken for one.
const IPV4_LOOPBACK = /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/;

export function stripHostBrackets(value) {
    return String(value || '').trim().replace(/^\[|\]$/g, '');
}

function comparableHost(value) {
    return stripHostBrackets(value).split('%')[0].toLowerCase();
}

export function isLoopbackHost(value) {
    const host = comparableHost(value);
    return host === 'localhost' || host === '::1' || IPV4_LOOPBACK.test(host);
}

// Hosts a server may print in its own URL that another machine cannot open.
export function isLoopbackOrWildcardHost(value) {
    return ['0.0.0.0', '::'].includes(comparableHost(value)) || isLoopbackHost(value);
}

export function isNetworkExposedAddress(value) {
    return !isLoopbackHost(value);
}

export function hostLooksLikeIp(value) {
    const host = comparableHost(value);
    if (host.includes(':'))
        return /^[0-9a-f:.]+$/.test(host);
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}
