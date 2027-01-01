import assert from 'node:assert/strict';
import test from 'node:test';

import { hostLooksLikeIp, isLoopbackHost, isLoopbackOrWildcardHost, stripHostBrackets } from '../src/host-address.js';

test('loopback hosts are recognized in every notation', () => {
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.0.1.1', '::1', '[::1]', '::ffff:127.0.0.1', '[::ffff:127.0.0.1]', '127.0.0.53%lo'])
        assert.equal(isLoopbackHost(host), true, host);
});

test('hostnames that merely start with 127. and network addresses are not loopback', () => {
    for (const host of ['127.example.com', '127.0.0.1.example.com', '0.0.0.0', '::', '192.168.1.20', 'mini-pc.local', '', undefined])
        assert.equal(isLoopbackHost(host), false, String(host));
});

test('wildcard binds count as local only when rewriting URLs', () => {
    for (const host of ['0.0.0.0', '::', '[::]', '127.0.0.1'])
        assert.equal(isLoopbackOrWildcardHost(host), true, host);
    assert.equal(isLoopbackOrWildcardHost('192.168.1.20'), false);
});

test('IP detection and bracket stripping', () => {
    for (const host of ['192.168.1.20', '[2001:DB8::1]', 'fe80::1%eth0'])
        assert.equal(hostLooksLikeIp(host), true, host);
    for (const host of ['mini-pc.local', ''])
        assert.equal(hostLooksLikeIp(host), false, host);
    assert.equal(stripHostBrackets(' [::1] '), '::1');
});
