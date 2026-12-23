import test from 'node:test';
import assert from 'node:assert/strict';

import {
    RELEASE_PAGE_URL,
    aptPolicyHasRepository,
    checkForPackageUpdate,
    checkForReleaseUpdate,
    compareReleaseVersions,
    parseAptPolicy,
    parseReleaseVersion,
} from '../src/update-check.js';

const REPOSITORY_POLICY = `cockpit-bookmarks:\n  Installed: 0.5.0-2\n  Candidate: 0.5.1-1\n  Version table:\n     0.5.1-1 500\n        500 https://packages.example.test stable/main all Packages\n *** 0.5.0-2 100\n        100 /var/lib/dpkg/status\n`;

test('parses installed/candidate versions and recognizes an APT repository source', () => {
    assert.deepEqual(parseAptPolicy(REPOSITORY_POLICY), {
        installed: '0.5.0-2',
        candidate: '0.5.1-1',
        repositoryAvailable: true,
    });
    assert.equal(aptPolicyHasRepository(REPOSITORY_POLICY), true);
});

test('standalone locally installed packages are not treated as repository-managed', () => {
    const output = `cockpit-bookmarks:\n  Installed: 0.7.1-1\n  Candidate: 0.7.1-1\n  Version table:\n *** 0.7.1-1 100\n        100 /var/lib/dpkg/status\n`;
    assert.deepEqual(parseAptPolicy(output), {
        installed: '0.7.1-1',
        candidate: '0.7.1-1',
        repositoryAvailable: false,
    });
});

test('normalizes missing installed package to null', () => {
    const policy = parseAptPolicy(`cockpit-bookmarks:\n  Installed: (none)\n  Candidate: 0.5.1-1\n`);
    assert.deepEqual(policy, { installed: null, candidate: '0.5.1-1', repositoryAvailable: false });
});

test('normalizes unavailable candidate to null', () => {
    const policy = parseAptPolicy(`cockpit-bookmarks:\n  Installed: 0.5.0-2\n  Candidate: (none)\n`);
    assert.deepEqual(policy, { installed: '0.5.0-2', candidate: null, repositoryAvailable: false });
});

test('handles empty or unexpected apt-cache output safely', () => {
    assert.deepEqual(parseAptPolicy(''), { installed: null, candidate: null, repositoryAvailable: false });
    assert.deepEqual(parseAptPolicy('N: Unable to locate package'), { installed: null, candidate: null, repositoryAvailable: false });
});

test('reports a newer installable repository candidate', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            if (args[0] === 'apt-cache')
                return REPOSITORY_POLICY;
            if (args[0] === 'dpkg')
                return '';
            throw new Error('unexpected command');
        },
    };

    assert.deepEqual(await checkForPackageUpdate(cockpit), {
        installed: '0.5.0-2',
        candidate: '0.5.1-1',
    });
    assert.deepEqual(calls, [
        ['apt-cache', 'policy', 'cockpit-bookmarks'],
        ['dpkg', '--compare-versions', '0.5.1-1', 'gt', '0.5.0-2'],
    ]);
});

test('skips version comparison for a standalone deb with no repository source', async () => {
    const calls = [];
    const cockpit = {
        spawn: async args => {
            calls.push(args);
            return `cockpit-bookmarks:\n  Installed: 0.7.1-1\n  Candidate: 0.7.1-1\n  Version table:\n *** 0.7.1-1 100\n        100 /var/lib/dpkg/status\n`;
        },
    };
    assert.equal(await checkForPackageUpdate(cockpit), null);
    assert.equal(calls.length, 1);
});

test('does not report the same repository candidate version', async () => {
    let compareCalled = false;
    const cockpit = {
        spawn: async args => {
            if (args[0] === 'apt-cache')
                return `cockpit-bookmarks:\n  Installed: 0.5.0-2\n  Candidate: 0.5.0-2\n  Version table:\n *** 0.5.0-2 500\n        500 https://packages.example.test stable/main all Packages\n`;
            compareCalled = true;
            return '';
        },
    };

    assert.equal(await checkForPackageUpdate(cockpit), null);
    assert.equal(compareCalled, false);
});

test('does not report a repository candidate that dpkg says is not newer', async () => {
    const cockpit = {
        spawn: async args => {
            if (args[0] === 'apt-cache')
                return `cockpit-bookmarks:\n  Installed: 0.5.1-1\n  Candidate: 0.5.0-2\n  Version table:\n *** 0.5.1-1 100\n        100 /var/lib/dpkg/status\n     0.5.0-2 500\n        500 https://packages.example.test stable/main all Packages\n`;
            throw new Error('dpkg compare returned false');
        },
    };

    assert.equal(await checkForPackageUpdate(cockpit), null);
});

test('fails silently when package tools are unavailable', async () => {
    const cockpit = {
        spawn: async () => {
            throw new Error('not found');
        },
    };

    assert.equal(await checkForPackageUpdate(cockpit), null);
    assert.equal(await checkForPackageUpdate(null), null);
});

const LATEST_RELEASE = JSON.stringify({
    tag_name: 'v0.8.0',
    html_url: 'https://github.com/ami3go/bookmarks/releases/tag/v0.8.0',
    draft: false,
    prerelease: false,
    published_at: '2026-10-01T12:00:00Z',
});

function releaseCockpit(body, calls = []) {
    return {
        http: options => {
            calls.push(['http', options]);
            return {
                get: (path, params, headers) => {
                    calls.push(['get', path, params, headers]);
                    return typeof body === 'string'
                        ? Promise.resolve(body)
                        : Promise.reject(body);
                },
            };
        },
    };
}

test('parses release tags and compares numeric version components', () => {
    assert.deepEqual(parseReleaseVersion('v0.8.0'), {
        numbers: [0, 8, 0],
        prerelease: [],
        text: '0.8.0',
    });
    assert.deepEqual(parseReleaseVersion('0.8'), {
        numbers: [0, 8],
        prerelease: [],
        text: '0.8',
    });
    assert.deepEqual(parseReleaseVersion('v1.0.0-rc.1+build.5'), {
        numbers: [1, 0, 0],
        prerelease: ['rc', '1'],
        text: '1.0.0-rc.1',
    });
    assert.equal(parseReleaseVersion('nightly'), null);
    assert.equal(parseReleaseVersion(''), null);

    assert.equal(compareReleaseVersions('0.8.0', '0.7.1'), 1);
    assert.equal(compareReleaseVersions('0.7.1', '0.8.0'), -1);
    assert.equal(compareReleaseVersions('v0.8.0', '0.8'), 0);
    assert.equal(compareReleaseVersions('0.8.0', '0.8.0-rc.1'), 1);
    assert.equal(compareReleaseVersions('0.8.0-rc.1', '0.8.0-rc.2'), -1);
    assert.equal(compareReleaseVersions('0.8.0-rc.2', '0.8.0-rc.10'), -1);
    assert.equal(compareReleaseVersions('0.8.0-alpha', '0.8.0-beta'), -1);
});

test('reports a newer published GitHub release for standalone installations', async () => {
    const calls = [];
    const result = await checkForReleaseUpdate(releaseCockpit(LATEST_RELEASE, calls), '0.7.1');

    assert.deepEqual(result, {
        installed: '0.7.1',
        version: '0.8.0',
        url: 'https://github.com/ami3go/bookmarks/releases/tag/v0.8.0',
    });
    assert.deepEqual(calls[0], ['http', { address: 'api.github.com', port: 443, tls: {} }]);
    assert.deepEqual(calls[1], [
        'get',
        '/repos/ami3go/bookmarks/releases/latest',
        undefined,
        { Accept: 'application/vnd.github+json', 'User-Agent': 'cockpit-bookmarks' },
    ]);
});

test('does not report the running version or an older GitHub release', async () => {
    const latest = `{"tag_name":"v0.7.1","html_url":"https://github.com/ami3go/bookmarks/releases/tag/v0.7.1","draft":false,"prerelease":false}`;
    assert.equal(await checkForReleaseUpdate(releaseCockpit(latest), '0.7.1'), null);

    const older = `{"tag_name":"v0.7.0","html_url":"https://github.com/ami3go/bookmarks/releases/tag/v0.7.0","draft":false,"prerelease":false}`;
    assert.equal(await checkForReleaseUpdate(releaseCockpit(older), '0.7.1'), null);
});

test('ignores draft and prerelease entries', async () => {
    const draft = `{"tag_name":"v0.8.0","html_url":"https://github.com/ami3go/bookmarks/releases/tag/v0.8.0","draft":true,"prerelease":false}`;
    const prerelease = `{"tag_name":"v0.8.0-rc.1","html_url":"https://github.com/ami3go/bookmarks/releases/tag/v0.8.0-rc.1","draft":false,"prerelease":true}`;

    assert.equal(await checkForReleaseUpdate(releaseCockpit(draft), '0.7.1'), null);
    assert.equal(await checkForReleaseUpdate(releaseCockpit(prerelease), '0.7.1'), null);
});

test('falls back to the releases page for a non-GitHub release URL', async () => {
    const release = `{"tag_name":"v0.8.0","html_url":"javascript:alert(1)","draft":false,"prerelease":false}`;
    const result = await checkForReleaseUpdate(releaseCockpit(release), '0.7.1');

    assert.equal(result.url, RELEASE_PAGE_URL);
});

test('fails silently when the release API is unavailable or malformed', async () => {
    assert.equal(await checkForReleaseUpdate({}, '0.7.1'), null);
    assert.equal(await checkForReleaseUpdate(null, '0.7.1'), null);
    assert.equal(await checkForReleaseUpdate(releaseCockpit('not json'), '0.7.1'), null);
    assert.equal(await checkForReleaseUpdate(releaseCockpit(new Error('network down')), '0.7.1'), null);
    assert.equal(await checkForReleaseUpdate(releaseCockpit(LATEST_RELEASE), 'not-a-version'), null);
});
