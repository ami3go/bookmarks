#!/usr/bin/env node

import { watch as watchFiles } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const esbuildModule = await import('esbuild');
const esbuild = esbuildModule.default ?? esbuildModule;

const watch = process.argv.includes('--watch');
const production = process.env.NODE_ENV === 'production';
const STATIC_SOURCE_FILES = new Set(['manifest.json']);

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Cockpit Bookmarks</title>
  <link href="../../static/branding.css" rel="stylesheet">
  <link href="index.css" rel="stylesheet">
  <script src="../base1/cockpit.js"></script>
  <script src="index.js" defer></script>
</head>
<body>
  <div id="app"></div>
</body>
</html>
`;

// A previous build may have run as a different user (for example inside a container), leaving dist/
// owned by someone else. Deleting it then fails with EACCES, which used to surface as a raw stack
// trace. Report the ownership clash with the exact remedy instead.
function describeOwner(stat) {
    return stat ? `uid ${stat.uid}, gid ${stat.gid}` : 'an unknown owner';
}

async function removeDist() {
    try {
        await fs.rm('dist', { recursive: true, force: true });
        return true;
    } catch (error) {
        if (error.code !== 'EACCES' && error.code !== 'EPERM')
            throw error;
        const stat = await fs.stat('dist').catch(() => null);
        const current = typeof process.getuid === 'function' ? `uid ${process.getuid()}` : 'the current user';
        console.error(
            `Cannot replace dist/: it is owned by ${describeOwner(stat)} but this build runs as ${current}.\n` +
            'This usually means an earlier build ran as another user (for example inside a container).\n' +
            'Fix the ownership and rebuild:\n' +
            `  sudo chown -R "$(id -u):$(id -g)" ${path.resolve('dist')}\n` +
            'or remove it as that user, then run make again.'
        );
        return false;
    }
}

// One-shot builds go into a fresh sibling directory that is swapped into place, so a failed build
// never leaves a half-written dist/ and stale hashed assets cannot accumulate. Watch mode rebuilds in
// place instead and needs no staging directory.
const stagingDir = watch ? null : await fs.mkdtemp(path.join(process.cwd(), '.dist-build-'));

async function discardStaging() {
    if (stagingDir)
        await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
}

async function publishStagedBuild() {
    if (!await removeDist()) {
        await discardStaging();
        return false;
    }
    await fs.rename(stagingDir, 'dist');
    return true;
}

const buildContext = await esbuild.context({
    entryPoints: ['src/index.jsx'],
    bundle: true,
    outdir: watch ? 'dist' : stagingDir,
    target: ['es2020'],
    minify: production,
    sourcemap: production ? false : 'linked',
    legalComments: 'external',
    assetNames: 'assets/[name]-[hash]',
    loader: {
        '.eot': 'file',
        '.gif': 'file',
        '.jpg': 'file',
        '.png': 'file',
        '.svg': 'file',
        '.ttf': 'file',
        '.woff': 'file',
        '.woff2': 'file'
    },
});

async function writeStaticFiles(directory = 'dist') {
    await Promise.all([
        fs.writeFile(path.join(directory, 'index.html'), html),
        fs.copyFile('src/manifest.json', path.join(directory, 'manifest.json')),
    ]);
}

if (watch) {
    // Watch mode rebuilds in place, so dist/ must be writable up front.
    if (!await removeDist()) {
        await buildContext.dispose();
        process.exit(1);
    }
    await fs.mkdir('dist', { recursive: true });
    await buildContext.rebuild();
    await writeStaticFiles();
} else {
    try {
        await buildContext.rebuild();
        await writeStaticFiles(stagingDir);
    } catch (error) {
        await discardStaging();
        throw error;
    } finally {
        await buildContext.dispose();
    }
    if (!await publishStagedBuild())
        process.exit(1);
}

if (watch) {
    await buildContext.watch();

    let staticWrite = Promise.resolve();
    const staticWatcher = watchFiles('src', (_eventType, filename) => {
        if (!filename || !STATIC_SOURCE_FILES.has(filename.toString()))
            return;

        staticWrite = staticWrite
            .catch(() => undefined)
            .then(writeStaticFiles)
            .then(() => console.log(`Updated static file: ${filename}`))
            .catch(error => console.error(`Could not update ${filename}:`, error));
    });

    console.log('Watching src/ for changes. Press Ctrl-C to stop.');
    await new Promise(resolve => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
    });

    staticWatcher.close();
    await staticWrite.catch(() => undefined);
    await buildContext.dispose();
}
