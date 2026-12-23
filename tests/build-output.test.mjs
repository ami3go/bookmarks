import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The build must not leave a half-written dist/ or a staging directory behind, and an unwritable dist/
// (for example one created by a build running as another user inside a container) must produce an
// actionable message instead of a raw EACCES stack trace.
async function temporaryProject() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cockpit-bookmarks-build-'));
    await fs.mkdir(path.join(directory, 'src'), { recursive: true });
    await fs.copyFile(path.join(repoRoot, 'build.js'), path.join(directory, 'build.js'));
    await fs.writeFile(path.join(directory, 'src', 'index.jsx'), 'console.log("build probe");\n');
    await fs.writeFile(path.join(directory, 'src', 'manifest.json'), '{"version":1}\n');
    // esbuild resolves plugins/loaders from the real checkout; reuse its installed dependencies.
    await fs.symlink(path.join(repoRoot, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
    return directory;
}

function runBuild(directory, extraArguments = []) {
    return spawnSync(process.execPath, ['build.js', ...extraArguments], {
        cwd: directory,
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'production' },
        timeout: 120_000,
    });
}

async function stagingDirectories(directory) {
    return (await fs.readdir(directory)).filter(name => name.startsWith('.dist-build-'));
}

test('a successful build publishes dist/ and leaves no staging directory', async () => {
    const directory = await temporaryProject();
    try {
        const result = runBuild(directory);
        assert.equal(result.status, 0, result.stderr);
        for (const file of ['index.html', 'index.js', 'manifest.json'])
            assert.ok((await fs.stat(path.join(directory, 'dist', file))).isFile(), `${file} was published`);
        assert.deepEqual(await stagingDirectories(directory), []);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('an unwritable dist/ reports the ownership clash and keeps the previous build', async t => {
    const directory = await temporaryProject();
    const dist = path.join(directory, 'dist');
    await fs.mkdir(dist, { recursive: true });
    await fs.writeFile(path.join(dist, 'previous.txt'), 'keep me\n');
    // Removing a directory entry requires write permission on the directory itself. Denying it
    // reproduces the EACCES a foreign-owned dist/ produces, without needing another user.
    await fs.chmod(dist, 0o555);
    t.after(async () => {
        await fs.chmod(dist, 0o755).catch(() => undefined);
        await fs.rm(directory, { recursive: true, force: true });
    });

    const result = runBuild(directory);
    assert.equal(result.status, 1, 'the build must fail rather than publish a partial dist/');
    assert.match(result.stderr, /Cannot replace dist\//);
    assert.match(result.stderr, /sudo chown -R/);
    assert.doesNotMatch(result.stderr, /triggerUncaughtException/, 'no raw stack trace');
    assert.equal(await fs.readFile(path.join(dist, 'previous.txt'), 'utf8'), 'keep me\n');
    assert.deepEqual(await stagingDirectories(directory), [], 'staging directory must be cleaned up');
});
