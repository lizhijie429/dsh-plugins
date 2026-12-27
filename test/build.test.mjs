import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  PLUGINS,
  commitMarketArtifacts,
  commitStagedMarket,
  fetchJson,
  parseArgs,
  publishedRelease,
  writeStagedArtifacts,
} from '../build.mjs'

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const BUILD_SOURCE = join(REPO_ROOT, 'build.mjs')
const BASELINE = {
  '@lizhijie429/dsh-task-notifier': {
    version: '0.15.2',
    time: '2026-12-25T05:51:46.107Z',
    homepage: 'https://github.com/lizhijie429/dsh-task-notifier#readme',
  },
  'dsh-root-temp-guard': {
    version: '0.15.10',
    time: '2026-12-25T05:51:19.787Z',
    homepage: 'https://github.com/lizhijie429/dsh-root-temp-guard#readme',
  },
  'dsh-push-privacy-guard': {
    version: '0.6.12',
    time: '2026-12-25T05:53:24.927Z',
    homepage: 'https://github.com/lizhijie429/dsh-push-privacy-guard#readme',
  },
  'dsh-plugin-runtime-gate': {
    version: '0.2.1',
    time: '2026-12-26T05:14:10.610Z',
    homepage: 'https://github.com/lizhijie429/dsh-plugin-runtime-gate#readme',
  },
}

function hasDshRuntime() {
  if (!process.env.DSH_INSTALL_DIR) return false
  if (process.env.DSH_NODE_EXECUTABLE && existsSync(process.env.DSH_NODE_EXECUTABLE)) return true
  return !process.env.DSH_INSTALL_DIR.toLowerCase().includes('.asar')
}

function dshRunner() {
  const executable = process.env.DSH_NODE_EXECUTABLE
  if (executable && existsSync(executable)) {
    return { command: executable, env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  return { command: process.execPath, env: {} }
}

function snapshot(root) {
  return {
    index: readFileSync(join(root, 'index.json'), 'utf8'),
    nojekyll: readFileSync(join(root, '.nojekyll'), 'utf8'),
    marker: existsSync(join(root, '.unvalidated-build'))
      ? readFileSync(join(root, '.unvalidated-build'), 'utf8')
      : null,
    icons: Object.fromEntries(
      readdirSync(join(root, 'icons')).sort().map(name => [name, readFileSync(join(root, 'icons', name), 'utf8')]),
    ),
  }
}

function stageDirs(root) {
  return readdirSync(root).filter(name => name.startsWith('.market-stage-'))
}

async function createFixture(t, options = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-market-build-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const marketRoot = join(workspace, 'dsh-plugins-market')
  mkdirSync(join(marketRoot, 'icons'), { recursive: true })
  copyFileSync(BUILD_SOURCE, join(marketRoot, 'build.mjs'))
  copyFileSync(join(REPO_ROOT, 'package.json'), join(marketRoot, 'package.json'))
  writeFileSync(join(marketRoot, 'index.json'), '{"sentinel":"old-index"}\n')
  writeFileSync(join(marketRoot, '.nojekyll'), 'old-nojekyll')
  for (const entry of PLUGINS) {
    writeFileSync(join(marketRoot, 'icons', entry.iconTarget), `old-icon:${entry.iconTarget}`)
  }

  const published = {}
  const local = {}
  const publishedEngines = options.publishedEngines ?? '^0.4.0-rc.1'
  for (const entry of PLUGINS) {
    const base = BASELINE[entry.name]
    const override = options.published?.[entry.name] ?? {}
    published[entry.name] = {
      version: base.version,
      engines: publishedEngines,
      time: base.time,
      ...override,
    }
    const localOverride = options.local?.[entry.name] ?? {}
    local[entry.name] = {
      version: published[entry.name].version,
      engines: published[entry.name].engines,
      ...localOverride,
    }

    const dir = join(workspace, entry.dir)
    const iconPath = join(dir, entry.iconSource)
    mkdirSync(dirname(iconPath), { recursive: true })
    writeFileSync(iconPath, `<svg data-plugin="${entry.name}"><title>new fixture icon</title></svg>\n`)
    mkdirSync(dirname(join(dir, 'cordis.patch.yml')), { recursive: true })
    writeFileSync(join(dir, 'cordis.patch.yml'), '[]\n')
    const manifest = {
      name: entry.name,
      version: local[entry.name].version,
      description: `fixture ${entry.name}`,
      type: 'module',
      engines: { node: '>=24.9', dsh: local[entry.name].engines },
      author: { name: `local-author-${entry.dir}` },
      homepage: `https://local.invalid/${entry.dir}`,
      repository: { type: 'git', url: `https://local.invalid/${entry.dir}.git` },
      keywords: [`local-only-${entry.dir}`],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)

    if (entry.singleIndex !== undefined) {
      const singlePath = join(dir, entry.singleIndex)
      mkdirSync(dirname(singlePath), { recursive: true })
      const metadata = { keywords: ['dsh', 'fixture'] }
      if (entry.name === 'dsh-root-temp-guard' || entry.name === 'dsh-plugin-runtime-gate') {
        metadata.category = entry.category
      }
      const plugin = {
        name: entry.name,
        title: entry.title,
        description: entry.description,
        icon: `icons/${entry.iconTarget}`,
        author: 'lizhijie429',
        homepage: base.homepage,
        repository: { url: `https://github.com/lizhijie429/${entry.dir}` },
        metadata,
        versions: [
          {
            version: published[entry.name].version,
            publishTimestamp: Math.floor(Date.parse(published[entry.name].time) / 1000),
            source: { type: 'npm' },
            engines: { dsh: published[entry.name].engines },
          },
        ],
      }
      if (options.mutateSingle?.[entry.name]) options.mutateSingle[entry.name](plugin)
      writeFileSync(
        singlePath,
        `${JSON.stringify({ format: 1, title: { en: 'Fixture', zh: 'Fixture' }, plugins: [plugin] }, null, 2)}\n`,
      )
    }
    runGit(dir, ['init', '-q'])
    runGit(dir, ['add', '-A'])
    runGit(dir, ['-c', 'user.name=Market Test', '-c', 'user.email=market@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture'])
  }

  const requests = []
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    let name
    try {
      name = decodeURIComponent(url.pathname.slice(1))
    } catch {
      res.writeHead(400)
      res.end('bad path')
      return
    }
    requests.push({ name, query: url.search, headers: req.headers })
    if (options.failName === name) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    const release = published[name]
    if (release === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    const entry = PLUGINS.find(candidate => candidate.name === name)
    const omitted = new Set(options.omitPublishedFields ?? [])
    const manifest = {
      name,
      version: release.version,
      engines: { dsh: release.engines },
    }
    if (!omitted.has('author')) manifest.author = { name: 'lizhijie429' }
    if (!omitted.has('homepage')) manifest.homepage = BASELINE[name].homepage
    if (!omitted.has('repository')) {
      manifest.repository = {
        type: 'git',
        url: `git+https://github.com/lizhijie429/${entry.dir}.git`,
      }
    }
    if (!omitted.has('keywords')) manifest.keywords = ['dsh', 'fixture']
    const document = {
      name,
      'dist-tags': { latest: release.version, next: release.version },
      time: { [release.version]: release.time },
      versions: { [release.version]: manifest },
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(document))
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => server.close(resolveClose)))
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  return {
    workspace,
    marketRoot,
    buildPath: join(marketRoot, 'build.mjs'),
    registry: `http://127.0.0.1:${address.port}`,
    requests,
    published,
  }
}

function runGit(dir, args) {
  execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
}

function runBuildResult(fixture, args, { plain = false, env = {} } = {}) {
  const runner = plain ? { command: process.execPath, env: {} } : dshRunner()
  const childEnv = {
    ...process.env,
    ...runner.env,
    ...env,
    DSH_MARKET_REGISTRY: fixture.registry,
  }
  if (plain) delete childEnv.ELECTRON_RUN_AS_NODE
  return new Promise((resolveResult, rejectResult) => {
    const child = spawn(runner.command, [fixture.buildPath, ...args], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) child.kill()
    }, 60_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      settled = true
      clearTimeout(timer)
      rejectResult(error)
    })
    child.on('close', code => {
      settled = true
      clearTimeout(timer)
      resolveResult({ status: code, stdout, stderr, text: `${stdout}\n${stderr}` })
    })
  })
}

test('parseArgs validates flags and forbidden combinations', () => {
  const defaults = parseArgs([], {})
  assert.equal(defaults.offline, false)
  assert.equal(defaults.skipParser, false)
  assert.equal(defaults.strictRelease, false)
  assert.equal(defaults.registry, 'https://registry.npmjs.org')
  const offline = parseArgs(['--offline'], {})
  assert.equal(offline.offline, true)
  assert.equal(offline.out, resolve(REPO_ROOT, 'index.offline.json'))
  assert.throws(() => parseArgs(['--offline', '--out', 'index.json'], {}), /refuses to overwrite formal index\.json/)
  assert.throws(
    () => parseArgs(['--offline', '--out', 'README.md'], {}),
    /inside the repository is limited to the ignored index\.offline\.json/,
  )
  const outside = join(tmpdir(), 'dsh-market-preview.json')
  assert.equal(parseArgs(['--offline', '--out', outside], {}).out, resolve(outside))
  assert.throws(() => parseArgs(['--strict-release', '--skip-parser'], {}), /cannot be combined/)
  assert.throws(() => parseArgs(['--strict-release', '--offline'], {}), /cannot be combined/)
  assert.throws(() => parseArgs(['--unknown-option'], {}), /unknown argument/)
  assert.throws(() => parseArgs(['--target-dsh=0.4.0-rc.1', '--offline'], {}), /not used by --offline/)
  assert.equal(parseArgs(['--target-dsh=0.4.0-rc.1', '--strict-release'], {}).targetDsh, '0.4.0-rc.1')
})

test('fetchJson uses no-store/no-cache, retries transient failures, and does not retry 404', async () => {
  const sleeps = []
  let calls = 0
  const fetchImpl = async (_url, init) => {
    calls++
    assert.equal(init.cache, 'no-store')
    assert.equal(init.headers['cache-control'], 'no-cache')
    if (calls < 3) return { ok: false, status: 503 }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  const value = await fetchJson('https://registry.invalid/example', {
    attempts: 3,
    baseDelayMs: 10,
    fetchImpl,
    sleepImpl: async ms => sleeps.push(ms),
  })
  assert.deepEqual(value, { ok: true })
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [10, 20])

  let notFoundCalls = 0
  const notFound = async () => {
    notFoundCalls++
    return { ok: false, status: 404 }
  }
  await assert.rejects(
    fetchJson('https://registry.invalid/missing', {
      attempts: 3,
      baseDelayMs: 10,
      fetchImpl: notFound,
      sleepImpl: async () => {},
    }),
    /404/,
  )
  assert.equal(notFoundCalls, 1)
})

test('publishedRelease requires published manifest data and never falls back to local values', async () => {
  const makeFetch = version => async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      'dist-tags': { latest: version },
      time: { [version]: '2026-12-26T05:14:10.610Z' },
      versions: {
        [version]: {
          name: 'example-plugin',
          version,
          engines: { dsh: '^0.4.0-rc.1' },
          author: { name: 'tester' },
        },
      },
    }),
  })
  const release = await publishedRelease('example-plugin', {
    registry: 'http://registry.invalid',
    fetchImpl: makeFetch('1.0.0'),
    attempts: 1,
  })
  assert.equal(release.version, '1.0.0')
  assert.equal(release.enginesDsh, '^0.4.0-rc.1')
  assert.equal(release.publishTimestamp, 1798262050)

  const missingEngines = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      'dist-tags': { latest: '1.0.0' },
      time: { '1.0.0': '2026-12-26T05:14:10.610Z' },
      versions: { '1.0.0': { name: 'example-plugin', version: '1.0.0' } },
    }),
  })
  await assert.rejects(
    publishedRelease('example-plugin', {
      registry: 'http://registry.invalid',
      fetchImpl: missingEngines,
      attempts: 1,
    }),
    /engines\.dsh/,
  )

  const missingTime = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { name: 'example-plugin', version: '1.0.0', engines: { dsh: '^0.4.0-rc.1' } } },
    }),
  })
  await assert.rejects(
    publishedRelease('example-plugin', {
      registry: 'http://registry.invalid',
      fetchImpl: missingTime,
      attempts: 1,
    }),
    /publish time/,
  )
})

test('commitMarketArtifacts rolls back icons and index when a later rename fails', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-market-commit-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const root = join(workspace, 'market')
  const stageDir = join(workspace, 'stage')
  mkdirSync(join(root, 'icons'), { recursive: true })
  writeFileSync(join(root, 'index.json'), 'old-index')
  writeFileSync(join(root, '.nojekyll'), 'old-nojekyll')
  writeFileSync(join(root, 'icons', 'example.svg'), 'old-icon')
  const source = join(workspace, 'source.svg')
  writeFileSync(source, 'new-icon')
  writeStagedArtifacts({
    stageDir,
    indexContent: 'new-index',
    icons: [{ source, target: 'example.svg' }],
  })
  const before = snapshot(root)
  let renames = 0
  const ops = {
    existsSync,
    renameSync(from, to) {
      renames++
      if (renames === 4) throw new Error('injected rename failure')
      renameSync(from, to)
    },
    rmSync,
  }
  assert.throws(() => commitMarketArtifacts({ root, stageDir, ops }), /injected rename failure/)
  assert.deepEqual(snapshot(root), before)
})

test('rollback failure preserves the recovery stage and reports the secondary error', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-market-rollback-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const root = join(workspace, 'market')
  const stageDir = join(workspace, 'stage')
  mkdirSync(join(root, 'icons'), { recursive: true })
  writeFileSync(join(root, 'index.json'), 'old-index')
  writeFileSync(join(root, '.nojekyll'), 'old-nojekyll')
  writeFileSync(join(root, 'icons', 'example.svg'), 'old-icon')
  const source = join(workspace, 'source.svg')
  writeFileSync(source, 'new-icon')
  let renames = 0
  const ops = {
    existsSync,
    renameSync(from, to) {
      renames++
      if (renames === 4) throw new Error('injected rename failure')
      if (renames === 5) throw new Error('injected rollback failure')
      renameSync(from, to)
    },
    rmSync,
  }
  const reports = []
  let caught
  assert.throws(
    () => commitStagedMarket({
      root,
      stageDir,
      indexContent: 'new-index',
      icons: [{ source, target: 'example.svg' }],
      commit: ({ root: targetRoot, stageDir: targetStage }) => commitMarketArtifacts({
        root: targetRoot,
        stageDir: targetStage,
        ops,
      }),
      reportError: message => reports.push(message),
    }),
    error => {
      caught = error
      return true
    },
  )
  assert.match(caught.message, /injected rename failure/)
  assert.match(caught.rollbackError.message, /injected rollback failure/)
  assert.equal(caught.preserveStage, true)
  assert.equal(existsSync(stageDir), true)
  assert.equal(existsSync(join(stageDir, 'backup-index.json')), true)
  assert.equal(readFileSync(join(stageDir, 'backup-index.json'), 'utf8'), 'old-index')
  assert.match(reports.join('\n'), /rollback failed while committing market artifacts: injected rollback failure/)
  assert.match(reports.join('\n'), /recovery stage preserved/)
})

test('unvalidated marker participates in the transaction and marker commit failure rolls back all artifacts', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-market-marker-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const root = join(workspace, 'market')
  const stageDir = join(workspace, 'stage')
  mkdirSync(join(root, 'icons'), { recursive: true })
  writeFileSync(join(root, 'index.json'), 'old-index')
  writeFileSync(join(root, '.nojekyll'), 'old-nojekyll')
  writeFileSync(join(root, 'icons', 'example.svg'), 'old-icon')
  const source = join(workspace, 'source.svg')
  writeFileSync(source, 'new-icon')
  const before = snapshot(root)
  let renames = 0
  const ops = {
    existsSync,
    renameSync(from, to) {
      renames++
      if (renames === 7) throw new Error('injected marker commit failure')
      renameSync(from, to)
    },
    rmSync,
  }
  const reports = []
  assert.throws(
    () => commitStagedMarket({
      root,
      stageDir,
      indexContent: 'new-index',
      icons: [{ source, target: 'example.svg' }],
      markerContent: '{"warning":"unvalidated"}\n',
      commit: ({ root: targetRoot, stageDir: targetStage }) => commitMarketArtifacts({
        root: targetRoot,
        stageDir: targetStage,
        ops,
      }),
      reportError: message => reports.push(message),
    }),
    /injected marker commit failure/,
  )
  assert.deepEqual(snapshot(root), before)
  assert.equal(existsSync(join(root, '.unvalidated-build')), false)
  assert.equal(existsSync(stageDir), false)
  assert.deepEqual(reports, [])
})

test('strict release succeeds with published data, aligned single indexes and a 0.4-compatible target', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t)
  const result = await runBuildResult(fixture, ['--strict-release'])
  assert.equal(result.status, 0, result.text)
  assert.match(result.stdout, /validated with @deepseek-ai\/dsh-plugin-market-index/)
  assert.match(result.stdout, /DSH compatibility target: 0\.4\.0-rc\.1/)
  const index = JSON.parse(readFileSync(join(fixture.marketRoot, 'index.json'), 'utf8'))
  const byName = Object.fromEntries(index.plugins.map(plugin => [plugin.name, plugin]))
  assert.equal(byName['dsh-plugin-runtime-gate'].versions[0].version, '0.2.1')
  assert.equal(byName['dsh-plugin-runtime-gate'].versions[0].publishTimestamp, 1798262050)
  assert.equal(byName['dsh-plugin-runtime-gate'].title.en, 'Runtime Gate')
  assert.equal(byName['dsh-plugin-runtime-gate'].title.zh, '运行时门禁')
  assert.deepEqual(
    byName['dsh-plugin-runtime-gate'].description,
    PLUGINS.find(entry => entry.name === 'dsh-plugin-runtime-gate').description,
  )
  assert.equal(byName['dsh-plugin-runtime-gate'].author, 'lizhijie429')
  assert.equal(byName['dsh-root-temp-guard'].title.en, 'DSH Temp File')
  assert.equal(byName['dsh-root-temp-guard'].title.zh, 'DSH 临时文件')
  assert.equal(byName['dsh-root-temp-guard'].metadata.category, 'dev')
  assert.equal(byName['dsh-push-privacy-guard'].versions[0].publishTimestamp, 1798178004)
  assert.equal(readFileSync(join(fixture.marketRoot, 'icons', 'task-notifier.svg'), 'utf8').includes('new fixture icon'), true)
  assert.equal(readFileSync(join(fixture.marketRoot, '.nojekyll'), 'utf8'), '')
  assert.equal(existsSync(join(fixture.marketRoot, '.unvalidated-build')), false)
  assert.equal(JSON.stringify(index).includes('local.invalid'), false)
  assert.equal(JSON.stringify(index).includes('local-author-'), false)
  assert.equal(JSON.stringify(index).includes('local-only-'), false)
  assert.deepEqual(stageDirs(fixture.marketRoot), [])
  assert.equal(fixture.requests.length, PLUGINS.length)
  assert.ok(fixture.requests.every(request => request.query.includes('ts=')))
})

test('normal build warns and strict release fails on unpublished version/engines drift and target incompatibility', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t, {
    publishedEngines: '^0.3.0-rc.5',
    local: {
      'dsh-root-temp-guard': {
        version: '9.9.9',
        engines: '^0.3.0-rc.5 || ^0.4.0-rc.1',
      },
    },
  })
  const normal = await runBuildResult(fixture, [])
  assert.equal(normal.status, 0, normal.text)
  assert.match(normal.stderr, /local version 9\.9\.9 is not published/)
  assert.match(normal.stderr, /local engines\.dsh .* differs from published/)
  assert.match(normal.stderr, /is not compatible with target DSH 0\.4\.0-rc\.1/)
  const index = JSON.parse(readFileSync(join(fixture.marketRoot, 'index.json'), 'utf8'))
  const rootGuard = index.plugins.find(plugin => plugin.name === 'dsh-root-temp-guard')
  assert.equal(rootGuard.versions[0].version, '0.15.10')
  assert.equal(rootGuard.versions[0].engines.dsh, '^0.3.0-rc.5')
  const afterNormal = snapshot(fixture.marketRoot)
  const strict = await runBuildResult(fixture, ['--strict-release'])
  assert.equal(strict.status, 1)
  assert.match(strict.stderr, /release gate failed/)
  assert.match(strict.stderr, /engines\.dsh/)
  assert.deepEqual(snapshot(fixture.marketRoot), afterNormal)
  assert.deepEqual(stageDirs(fixture.marketRoot), [])
})

test('single-plugin index drift is a warning normally and a release-gate failure in strict mode', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t, {
    mutateSingle: {
      'dsh-root-temp-guard'(plugin) {
        plugin.title = { en: 'Old Title', zh: '旧标题' }
      },
      'dsh-plugin-runtime-gate'(plugin) {
        plugin.description.en = 'Old gate description'
      },
    },
  })
  const normal = await runBuildResult(fixture, [])
  assert.equal(normal.status, 0, normal.text)
  assert.match(normal.stderr, /title differs from the unified mapping/)
  assert.match(normal.stderr, /description differs from the unified mapping/)
  const strict = await runBuildResult(fixture, ['--strict-release'])
  assert.equal(strict.status, 1)
  assert.match(strict.stderr, /title differs from the unified mapping/)
  assert.match(strict.stderr, /description differs from the unified mapping/)
})

test('missing published metadata is omitted, never replaced by local fields, and fails the release gate', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t, {
    omitPublishedFields: ['author', 'homepage', 'repository', 'keywords'],
  })
  const normal = await runBuildResult(fixture, [])
  assert.equal(normal.status, 0, normal.text)
  assert.match(normal.stderr, /no usable author; author is omitted/)
  assert.match(normal.stderr, /no usable homepage; homepage is omitted/)
  assert.match(normal.stderr, /no usable repository; repository is omitted/)
  assert.match(normal.stderr, /no keywords array; keywords are omitted/)
  const index = JSON.parse(readFileSync(join(fixture.marketRoot, 'index.json'), 'utf8'))
  for (const plugin of index.plugins) {
    assert.equal(Object.hasOwn(plugin, 'author'), false)
    assert.equal(Object.hasOwn(plugin, 'homepage'), false)
    assert.equal(Object.hasOwn(plugin, 'repository'), false)
    assert.equal(Object.hasOwn(plugin.metadata, 'keywords'), false)
  }
  const serialized = JSON.stringify(index)
  assert.equal(serialized.includes('local.invalid'), false)
  assert.equal(serialized.includes('local-author-'), false)
  assert.equal(serialized.includes('local-only-'), false)
  const afterNormal = snapshot(fixture.marketRoot)
  const strict = await runBuildResult(fixture, ['--strict-release'])
  assert.equal(strict.status, 1)
  assert.match(strict.stderr, /release gate failed/)
  assert.match(strict.stderr, /no usable author/)
  assert.deepEqual(snapshot(fixture.marketRoot), afterNormal)
})

test('parser rejection fails before any generated artifact changes', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t, {
    publishedEngines: 'not-a-range',
  })
  const before = snapshot(fixture.marketRoot)
  const result = await runBuildResult(fixture, [])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /index failed validation/)
  assert.deepEqual(snapshot(fixture.marketRoot), before)
  assert.deepEqual(stageDirs(fixture.marketRoot), [])
  assert.equal(existsSync(join(fixture.marketRoot, '.unvalidated-build')), false)
})

test('registry failure after earlier plugins fetched writes no partial result', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t, { failName: 'dsh-plugin-runtime-gate' })
  const before = snapshot(fixture.marketRoot)
  const result = await runBuildResult(fixture, [])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /404/)
  assert.deepEqual(snapshot(fixture.marketRoot), before)
  assert.deepEqual(stageDirs(fixture.marketRoot), [])
})

test('parser load failure is fail-closed; explicit skip writes a marker that a validated build clears', async t => {
  const fixture = await createFixture(t)
  const before = snapshot(fixture.marketRoot)
  const missingInstall = { DSH_INSTALL_DIR: join(fixture.workspace, 'missing-dsh') }
  const failed = await runBuildResult(fixture, [], { plain: true, env: missingInstall })
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, /Format-1 validation is fail-closed/)
  assert.deepEqual(snapshot(fixture.marketRoot), before)
  assert.deepEqual(stageDirs(fixture.marketRoot), [])

  const skipped = await runBuildResult(fixture, ['--skip-parser'], { plain: true, env: missingInstall })
  assert.equal(skipped.status, 0, skipped.text)
  assert.match(skipped.stderr, /WARNING: --skip-parser/)
  assert.equal(existsSync(join(fixture.marketRoot, '.unvalidated-build')), true)
  const index = JSON.parse(readFileSync(join(fixture.marketRoot, 'index.json'), 'utf8'))
  assert.equal(index.plugins.find(plugin => plugin.name === 'dsh-plugin-runtime-gate').versions[0].version, '0.2.1')

  if (hasDshRuntime()) {
    const validated = await runBuildResult(fixture, [], { env: { DSH_INSTALL_DIR: process.env.DSH_INSTALL_DIR } })
    assert.equal(validated.status, 0, validated.text)
    assert.equal(existsSync(join(fixture.marketRoot, '.unvalidated-build')), false)
  }
})

test('offline preview never changes formal artifacts and refuses to target index.json', { skip: !hasDshRuntime() }, async t => {
  const fixture = await createFixture(t)
  const before = snapshot(fixture.marketRoot)
  const preview = await runBuildResult(fixture, ['--offline'])
  assert.equal(preview.status, 0, preview.text)
  assert.match(preview.stderr, /offline preview:/)
  assert.deepEqual(snapshot(fixture.marketRoot), before)
  const previewPath = join(fixture.marketRoot, 'index.offline.json')
  assert.equal(existsSync(previewPath), true)
  const index = JSON.parse(readFileSync(previewPath, 'utf8'))
  assert.equal(index.plugins.find(plugin => plugin.name === 'dsh-plugin-runtime-gate').versions[0].version, '0.2.1')
  assert.deepEqual(stageDirs(fixture.marketRoot), [])

  const refused = await runBuildResult(fixture, ['--offline', '--out', 'index.json'])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /refuses to overwrite formal index\.json/)
  const refusedSource = await runBuildResult(fixture, ['--offline', '--out', 'build.mjs'])
  assert.equal(refusedSource.status, 1)
  assert.match(refusedSource.stderr, /inside the repository is limited to the ignored index\.offline\.json/)
  assert.deepEqual(snapshot(fixture.marketRoot), before)

  const outside = join(fixture.workspace, 'outside-preview.json')
  const externalPreview = await runBuildResult(fixture, ['--offline', '--out', outside])
  assert.equal(externalPreview.status, 0, externalPreview.text)
  assert.equal(existsSync(outside), true)
  assert.equal(JSON.parse(readFileSync(outside, 'utf8')).plugins.length, PLUGINS.length)
  assert.deepEqual(snapshot(fixture.marketRoot), before)
})

test('LICENSE, LF attributes and preview ignore rules are present', () => {
  assert.equal(existsSync(join(REPO_ROOT, 'LICENSE')), true)
  assert.match(readFileSync(join(REPO_ROOT, 'LICENSE'), 'utf8'), /^MIT License/)
  assert.match(readFileSync(join(REPO_ROOT, '.gitattributes'), 'utf8'), /\* text=auto eol=lf/)
  assert.match(readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8'), /index\.offline\.json/)
})
