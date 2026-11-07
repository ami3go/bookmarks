export const PACKAGE_NAME = 'cockpit-bookmarks';
const GITHUB_REPOSITORY = 'ami3go/bookmarks';
export const RELEASE_PAGE_URL = `https://github.com/${GITHUB_REPOSITORY}/releases`;
const LATEST_RELEASE_API_PATH = `/repos/${GITHUB_REPOSITORY}/releases/latest`;

const RELEASE_REQUEST_TIMEOUT_MS = 10000;

function policyVersion(value) {
    if (!value || value === '(none)')
        return null;
    return value;
}

export function aptPolicyHasRepository(output) {
    return String(output || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .some(line => /^\d+\s+\S+/.test(line) && !line.includes('/var/lib/dpkg/status'));
}

export function parseAptPolicy(output) {
    const text = String(output || '');
    const installed = text.match(/^\s*Installed:\s*(\S+)\s*$/m)?.[1] || null;
    const candidate = text.match(/^\s*Candidate:\s*(\S+)\s*$/m)?.[1] || null;

    return {
        installed: policyVersion(installed),
        candidate: policyVersion(candidate),
        repositoryAvailable: aptPolicyHasRepository(text),
    };
}

export async function checkForPackageUpdate(cockpit) {
    if (!cockpit?.spawn)
        return null;

    const spawnOptions = {
        err: 'ignore',
        environ: ['LC_ALL=C'],
    };

    try {
        const output = await cockpit.spawn(
            ['apt-cache', 'policy', PACKAGE_NAME],
            spawnOptions
        );
        const { installed, candidate, repositoryAvailable } = parseAptPolicy(output);

        // A standalone `apt install ./package.deb` is represented only by the
        // dpkg status database. There is no repository candidate to monitor, so
        // do not run a meaningless version comparison or imply update coverage.
        if (!repositoryAvailable || !installed || !candidate || installed === candidate)
            return null;

        try {
            await cockpit.spawn(
                ['dpkg', '--compare-versions', candidate, 'gt', installed],
                spawnOptions
            );
        } catch (_) {
            return null;
        }

        return { installed, candidate };
    } catch (_) {
        // Update notification is optional. Non-Debian hosts and systems without
        // apt-cache/dpkg should keep running without displaying an error.
        return null;
    }
}

export function parseReleaseVersion(value) {
    const match = String(value || '')
        .trim()
        .match(/^[vV]?(\d+(?:\.\d+){0,2})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
    if (!match)
        return null;

    return {
        numbers: match[1].split('.').map(Number),
        prerelease: match[2] ? match[2].split('.') : [],
        text: match[2] ? `${match[1]}-${match[2]}` : match[1],
    };
}

export function compareReleaseVersions(left, right) {
    const parsedLeft = typeof left === 'string' ? parseReleaseVersion(left) : left;
    const parsedRight = typeof right === 'string' ? parseReleaseVersion(right) : right;
    if (!parsedLeft || !parsedRight)
        return null;

    const length = Math.max(parsedLeft.numbers.length, parsedRight.numbers.length);
    for (let index = 0; index < length; index += 1) {
        const difference = (parsedLeft.numbers[index] || 0) - (parsedRight.numbers[index] || 0);
        if (difference !== 0)
            return difference < 0 ? -1 : 1;
    }

    if (!parsedLeft.prerelease.length && !parsedRight.prerelease.length)
        return 0;
    if (!parsedLeft.prerelease.length)
        return 1;
    if (!parsedRight.prerelease.length)
        return -1;

    const prereleaseLength = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
    for (let index = 0; index < prereleaseLength; index += 1) {
        const leftPart = parsedLeft.prerelease[index];
        const rightPart = parsedRight.prerelease[index];
        if (leftPart === undefined)
            return -1;
        if (rightPart === undefined)
            return 1;

        const leftNumeric = /^\d+$/.test(leftPart);
        const rightNumeric = /^\d+$/.test(rightPart);
        if (leftNumeric && rightNumeric) {
            const difference = Number(leftPart) - Number(rightPart);
            if (difference !== 0)
                return difference < 0 ? -1 : 1;
        } else if (leftNumeric) {
            return -1;
        } else if (rightNumeric) {
            return 1;
        } else if (leftPart !== rightPart) {
            return leftPart < rightPart ? -1 : 1;
        }
    }

    return 0;
}

function safeReleaseUrl(value) {
    try {
        const url = new URL(value);
        const releasePath = `/${GITHUB_REPOSITORY}/releases`;
        if (url.protocol === 'https:' && url.hostname === 'github.com' && (url.pathname === releasePath || url.pathname.startsWith(`${releasePath}/`)))
            return url.toString();
    } catch (_) {
        // Fall through to the repository releases page.
    }
    return RELEASE_PAGE_URL;
}

function requestResult(request, timeoutMs) {
    if (!request || typeof request.then !== 'function')
        return Promise.resolve(request);

    return new Promise(resolve => {
        let settled = false;
        let timer = null;

        const finish = value => {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            resolve(value);
        };

        timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            try {
                request.close?.('timeout');
            } catch (_) {
                // The request is already gone.
            }
            resolve(null);
        }, timeoutMs);

        request.then(finish, () => finish(null));
    });
}

export async function checkForReleaseUpdate(cockpit, currentVersion) {
    if (!cockpit?.http)
        return null;

    const installed = parseReleaseVersion(currentVersion);
    if (!installed)
        return null;

    try {
        const request = cockpit.http({
            address: 'api.github.com',
            port: 443,
            tls: {},
        }).get(LATEST_RELEASE_API_PATH, undefined, {
            Accept: 'application/vnd.github+json',
            'User-Agent': PACKAGE_NAME,
        });
        const body = await requestResult(request, RELEASE_REQUEST_TIMEOUT_MS);
        if (!body)
            return null;

        const release = JSON.parse(body);
        if (!release || release.draft || release.prerelease)
            return null;

        const version = parseReleaseVersion(release.tag_name);
        if (!version)
            return null;

        if (compareReleaseVersions(version, installed) <= 0)
            return null;

        return {
            installed: installed.text,
            version: version.text,
            url: safeReleaseUrl(release.html_url),
        };
    } catch (_) {
        // The GitHub check is optional. Offline hosts, blocked networks, and
        // API rate limits must not affect the rest of the application.
        return null;
    }
}
