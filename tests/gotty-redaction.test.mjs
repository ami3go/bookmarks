import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    TERMINAL_INSPECTION_SCRIPT,
    parseTerminalInspectionFacts,
} from '../src/terminal-inspect.js';

function inspectFixture(provider, argv) {
    const directory = mkdtempSync(join(tmpdir(), 'bookmarks-terminal-inspect-'));
    const cmdline = join(directory, 'cmdline');
    try {
        writeFileSync(cmdline, Buffer.from(`${argv.join('\0')}\0`));
        const result = spawnSync(
            'bash',
            ['-c', TERMINAL_INSPECTION_SCRIPT, 'bash', provider, '1', cmdline],
            { encoding: 'utf8' }
        );
        assert.equal(result.status, 0, result.stderr);
        return { raw: result.stdout, facts: parseTerminalInspectionFacts(result.stdout) };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test('GoTTY host inspection handles every credential spelling without exporting the secret', () => {
    const variants = [
        ['gotty', '--credential', 'admin:s3cret', '--tls', '--permit-write', '--path', '/console', 'bash'],
        ['gotty', '--credential=admin:s3cret', '--tls', 'bash'],
        ['gotty', '-credential', 'admin:s3cret', '-m', '/console', 'bash'],
        ['gotty', '-credential=admin:s3cret', '-t', 'bash'],
        ['gotty', '-c=admin:s3cret', '-w', 'bash'],
    ];

    for (const argv of variants) {
        const { raw, facts } = inspectFixture('gotty', argv);
        assert.equal(facts.inspected, true);
        assert.equal(facts.authentication, true);
        assert.equal(raw.includes('s3cret'), false);
        assert.equal(raw.includes('admin'), false);
    }

    const detailed = inspectFixture('gotty', variants[0]).facts;
    assert.equal(detailed.tls, true);
    assert.equal(detailed.permitWrite, true);
    assert.equal(detailed.path, '/console/');

    // GoTTY's flag parser rejects attached values for -c, so this spelling is an
    // unknown option rather than a credential. Its value is still never exported.
    const attached = inspectFixture('gotty', ['gotty', '-cadmin:s3cret', '-w', 'bash']);
    assert.equal(attached.facts.authentication, false);
    assert.equal(attached.facts.unknownOptions, true);
    assert.equal(attached.raw.includes('s3cret'), false);
});

test('GoTTY single-dash value options are not mistaken for an attached credential', () => {
    const closeSignal = inspectFixture('gotty', ['gotty', '-close-signal', '9', '--permit-write', '--path', 'term', 'bash']).facts;
    assert.equal(closeSignal.authentication, false);
    assert.equal(closeSignal.permitWrite, true);
    assert.equal(closeSignal.path, '/term/');

    for (const argv of [
        ['gotty', '-config', '/etc/gotty.conf', '-w', 'bash'],
        ['gotty', '-close-timeout', '30', '-w', 'bash'],
    ]) {
        const { facts } = inspectFixture('gotty', argv);
        assert.equal(facts.authentication, false, argv.join(' '));
        assert.equal(facts.permitWrite, true, argv.join(' '));
        assert.equal(facts.unknownOptions, false, argv.join(' '));
    }
});

test('ttyd host inspection handles attached, bundled and long credential spellings', () => {
    const variants = [
        ['ttyd', '-cadmin:s3cret', 'bash'],
        ['ttyd', '-Wc', 'admin:s3cret', 'bash'],
        ['ttyd', '--cred=admin:s3cret', 'bash'],
        ['ttyd', '--credential', 'admin:s3cret', 'bash'],
        ['ttyd', '--auth-header', 'X-Auth', 'bash'],
    ];

    for (const argv of variants) {
        const { raw, facts } = inspectFixture('ttyd', argv);
        assert.equal(facts.inspected, true);
        assert.equal(facts.authentication, true);
        assert.equal(raw.includes('s3cret'), false);
        assert.equal(raw.includes('admin'), false);
    }

    assert.equal(inspectFixture('ttyd', variants[1]).facts.permitWrite, true);
});

test('ttyd option grammar does not swallow writable flags and consumes value options', () => {
    const facts = inspectFixture('ttyd', [
        'ttyd', '-B', '-W', '-d', '7', '-U', 'user', '-I', 'index.html', '-f', 'monospace', '-b', '/term', 'bash',
    ]).facts;

    assert.equal(facts.permitWrite, true);
    assert.equal(facts.path, '/term/');
    assert.equal(facts.unknownOptions, false);
});

test('ttyd long flags such as --ipv6 and --url-arg do not hide a later --writable', () => {
    for (const argv of [
        ['ttyd', '--ipv6', '--writable', 'bash'],
        ['ttyd', '--url-arg', '--writable', 'bash'],
        ['ttyd', '--check-origin', '-a', '-O', '--writable', 'bash'],
    ]) {
        const { facts } = inspectFixture('ttyd', argv);
        assert.equal(facts.permitWrite, true, argv.join(' '));
        assert.equal(facts.unknownOptions, false, argv.join(' '));
    }

    const facts = inspectFixture('ttyd', [
        'ttyd', '--socket-owner', 'user:group', '--index', '/srv/index.html', '--srv-buf-size', '8192',
        '--base-path', '/term', '--writable', 'bash',
    ]).facts;
    assert.equal(facts.permitWrite, true);
    assert.equal(facts.path, '/term/');
    assert.equal(facts.unknownOptions, false);
});

test('terminal inspection rejects malformed PIDs before reading proc', () => {
    const result = spawnSync(
        'bash',
        ['-c', TERMINAL_INSPECTION_SCRIPT, 'bash', 'gotty', '../1'],
        { encoding: 'utf8' }
    );
    assert.notEqual(result.status, 0);
});
