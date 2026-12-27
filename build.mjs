#!/usr/bin/env node
/**
 * Regenerate the unified DSH plugin market index (format 1) for
 * lizhijie429's plugins, served from GitHub Pages.
 *
 * Formal builds list each plugin's npm `dist-tags.latest` release and copy the
 * published manifest fields (`engines.dsh`, author, homepage, repository,
 * keywords) and npm publish time. Local versions, local `engines.dsh` changes
 * and git commit times are never written into the formal index.
 *
 * The installed DSH runtime is the compatibility target by default. Its
 * official market-index parser validates the complete in-memory index before
 * any generated artifact is replaced. The DSH `latest` npm tag is not assumed
 * to be the running Desktop release (`next` can lead it).
 */

import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const WORKSPACE = dirname(ROOT)
const ICONS = join(ROOT, 'icons')
const INDEX_PATH = join(ROOT, 'index.json')
const NOJEKYLL_PATH = join(ROOT, '.nojekyll')
const INDEX_URL = 'https://lizhijie429.github.io/dsh-plugins/index.json'
const DEFAULT_REGISTRY = 'https://registry.npmjs.org'

/** Display copy per plugin; published data comes from npm, icons from the repo. */
export const PLUGINS = [
  {
    name: '@lizhijie429/dsh-task-notifier',
    dir: 'dsh-task-notifier',
    iconSource: 'assets/plugin-icon.svg',
    iconTarget: 'task-notifier.svg',
    singleIndex: 'docs/index.json',
    category: 'notify',
    title: { en: 'DSH Task Notifier', zh: 'DSH 任务通知' },
    description: {
      en: 'Turns DSH turn outcomes, pending approvals, questions and plan reviews into desktop notifications (Windows toasts branded as DSH, with reminders and sound), and auto-continues after failed network or model requests.',
      zh: '把 DSH 任务结果、待审批、提问与计划审查变成桌面通知（Windows Toast 使用 DSH 图标与名称，含重复提醒与提示音），并在网络或模型请求失败后自动发送「继续」。',
    },
  },
  {
    name: 'dsh-root-temp-guard',
    dir: 'dsh-root-temp-guard',
    iconSource: 'assets/icon.svg',
    iconTarget: 'root-temp-guard.svg',
    singleIndex: 'docs/index.json',
    category: 'dev',
    title: { en: 'DSH Temp File', zh: 'DSH 临时文件' },
    description: {
      en: 'Blocks tool calls that create temporary files or directories in the workspace root, creates the unified temp directory and adds it to .gitignore when missing, moves new root-level temp entries into tmp/_quarantine at turn end, and ships a graphical settings page with live saves.',
      zh: '拦截在仓库根目录创建临时文件或目录的工具调用；缺少统一临时目录时自动创建并写入 .gitignore，在回合结束时把新增的根目录临时项移入 tmp/_quarantine，并提供保存即生效的图形化设置页。',
    },
  },
  {
    name: 'dsh-push-privacy-guard',
    dir: 'dsh-push-privacy-guard',
    iconSource: 'icon.svg',
    iconTarget: 'push-privacy-guard.svg',
    singleIndex: 'market/index.json',
    category: 'security',
    title: { en: 'Push Privacy Guard', zh: '提交推送隐私检查' },
    description: {
      en: 'Checks git commit and push for local paths, user information, API keys and secrets before upload; blocks unapproved content, asks the user through the DSH approval UI, and keeps approved items in a manageable whitelist.',
      zh: '提交/推送前扫描本地路径、用户信息、API Key、私钥等敏感信息；未授权内容不会上传，命中时通过 DSH 审批面板请求一次性授权，授权项进入可管理的白名单。',
    },
  },
  {
    name: 'dsh-plugin-runtime-gate',
    dir: 'dsh-plugin-runtime-gate',
    iconSource: 'assets/icon.svg',
    iconTarget: 'runtime-gate.svg',
    singleIndex: 'docs/index.json',
    category: 'dev',
    title: { en: 'Runtime Gate', zh: '运行时门禁' },
    description: {
      en: 'Verifies DSH plugins in an isolated headless profile with a loopback mock LLM: observes agent, tool and filesystem hooks plus lifecycle events, runs L4 scenarios, checks clean uninstall at L5, emits hash-bound receipts and a compatibility matrix, and provides a graphical settings board.',
      zh: '在隔离的 headless profile 中用回环 Mock LLM 验证 DSH 插件：观测 agent、工具与文件系统 Hook 及生命周期事件，支持 L4 场景、L5 卸载检查、哈希绑定收据与兼容性矩阵，并提供图形化设置状态板。',
    },
  },
]

const INDEX_METADATA = {
  categories: {
    notify: { title: { en: 'Notifications', zh: '通知提醒' } },
    security: { title: { en: 'Security & privacy', zh: '安全与隐私' } },
    // Kept identical to the root-temp-guard single-plugin index.
    dev: { title: { en: 'Development', zh: '开发工具' } },
  },
  labels: {},
  sortKeys: {},
}

const defaultCommitIo = { existsSync, renameSync, rmSync }

function samePath(a, b) {
  const left = resolve(a)
  const right = resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function git(dir, ...args) {
  return execFileSync('git', ['-C', join(WORKSPACE, dir), ...args], { encoding: 'utf8' }).trim()
}

function repositoryUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  return value.trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/#.*$/, '')
}

function releaseRepositoryUrl(release) {
  const raw = typeof release.repository === 'string' ? release.repository : release.repository?.url
  return repositoryUrl(raw)
}

function authorName(value) {
  if (typeof value === 'string') {
    const text = value.trim()
    return text === '' ? undefined : text
  }
  if (value && typeof value.name === 'string') {
    const text = value.name.trim()
    return text === '' ? undefined : text
  }
  return undefined
}

function sleep(ms) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, ms))
}

/** Parse build flags and validate mutually incompatible combinations. */
export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const options = {
    offline: false,
    skipParser: false,
    strictRelease: false,
    targetDsh: undefined,
    registry: typeof env.DSH_MARKET_REGISTRY === 'string' && env.DSH_MARKET_REGISTRY.trim() !== ''
      ? env.DSH_MARKET_REGISTRY.trim()
      : DEFAULT_REGISTRY,
    out: undefined,
    help: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--offline') options.offline = true
    else if (arg === '--skip-parser') options.skipParser = true
    else if (arg === '--strict-release') options.strictRelease = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--target-dsh' || arg === '--registry' || arg === '--out') {
      const value = argv[++index]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`)
      if (arg === '--target-dsh') options.targetDsh = value
      else if (arg === '--registry') options.registry = value
      else options.out = value
    } else if (arg.startsWith('--target-dsh=')) options.targetDsh = arg.slice('--target-dsh='.length)
    else if (arg.startsWith('--registry=')) options.registry = arg.slice('--registry='.length)
    else if (arg.startsWith('--out=')) options.out = arg.slice('--out='.length)
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (options.help) return options
  if (options.targetDsh !== undefined && options.targetDsh.trim() === '') throw new Error('--target-dsh requires a non-empty version')
  if (options.out !== undefined && !options.offline) throw new Error('--out is only supported with --offline; formal builds always write index.json')
  if (options.offline && options.strictRelease) throw new Error('--strict-release cannot be combined with --offline')
  if (options.strictRelease && options.skipParser) throw new Error('--strict-release requires parser validation and cannot be combined with --skip-parser')
  if (options.offline && options.targetDsh !== undefined) throw new Error('--target-dsh is not used by --offline previews')
  let registryUrl
  try {
    registryUrl = new URL(options.registry)
  } catch {
    throw new Error(`invalid registry URL: ${options.registry}`)
  }
  if (registryUrl.protocol !== 'http:' && registryUrl.protocol !== 'https:') {
    throw new Error(`registry URL must use http or https: ${options.registry}`)
  }
  options.registry = options.registry.replace(/\/+$/, '')
  if (options.offline) {
    const output = resolve(ROOT, options.out ?? 'index.offline.json')
    if (samePath(output, INDEX_PATH)) throw new Error('--offline refuses to overwrite formal index.json')
    if (samePath(output, NOJEKYLL_PATH)) throw new Error('--offline refuses to overwrite .nojekyll')
    if (samePath(output, ICONS) || output.toLowerCase().startsWith((resolve(ICONS) + sep).toLowerCase())) {
      throw new Error('--offline refuses to write into icons/')
    }
    const relativeToRoot = relative(ROOT, output)
    const insideRoot = relativeToRoot === ''
      || (!isAbsolute(relativeToRoot) && relativeToRoot !== '..' && !relativeToRoot.startsWith(`..${sep}`))
    if (insideRoot && !samePath(output, join(ROOT, 'index.offline.json'))) {
      throw new Error(
        '--offline --out inside the repository is limited to the ignored index.offline.json; ' +
          'use a path outside the repository for another preview filename',
      )
    }
    options.out = output
  }
  return options
}

function printHelp() {
  console.log(`Usage: node build.mjs [options]

Formal build (default):
  Reads each plugin's npm dist-tags.latest, validates with the installed DSH
  market-index parser, and atomically replaces index.json, icons/ and .nojekyll.

  --target-dsh <version>   Check compatibility against this DSH version instead
                           of the installed DSH runtime.
  --strict-release         Fail on DSH incompatibility, unpublished local
                           version/engines changes, or single-index drift.
  --skip-parser            Emergency explicit skip of format-1 validation; writes
                           an unvalidated marker. Never allowed with --strict-release.
  --registry <url>         npm registry base URL (default ${DEFAULT_REGISTRY}).
  --offline                Build an ignored preview from local manifests and
                           git commit times; never writes formal artifacts.
  --out <file>             Offline preview destination: the ignored
                           index.offline.json or a path outside the repository.
  --help, -h               Show this help.
`)
}

/**
 * Fetch JSON with an explicit uncached request and a bounded retry/backoff
 * policy. 4xx responses other than 408/425/429 fail immediately.
 */
export async function fetchJson(url, {
  attempts = 3,
  timeoutMs = 15_000,
  baseDelayMs = 300,
  fetchImpl = globalThis.fetch,
  sleepImpl = sleep,
} = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error('fetch attempts must be a positive integer')
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable in this runtime')
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        headers: { accept: 'application/json', 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (response.ok) return await response.json()
      const error = new Error(`npm registry answered ${response.status} for ${url}`)
      error.status = response.status
      const retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500
      if (!retryable) throw error
      lastError = error
    } catch (error) {
      lastError = error
      if (typeof error?.status === 'number' && error.status < 500 && ![408, 425, 429].includes(error.status)) throw error
    }
    if (attempt < attempts) await sleepImpl(baseDelayMs * 2 ** (attempt - 1))
  }
  throw lastError
}

/** The published version of a package: npm latest tag, manifest and publish time. */
export async function publishedRelease(name, options = {}) {
  const registry = String(options.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const document = await fetchJson(`${registry}/${encodeURIComponent(name)}?ts=${Date.now()}`, options)
  const version = document?.['dist-tags']?.latest
  if (typeof version !== 'string' || version === '') throw new Error(`npm has no dist-tags.latest for ${name}`)
  const manifest = document?.versions?.[version]
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`npm latest ${name}@${version} has no published manifest`)
  }
  if (manifest.name !== undefined && manifest.name !== name) {
    throw new Error(`npm latest ${name}@${version} manifest names ${manifest.name}`)
  }
  const publishedAt = document?.time?.[version]
  const publishTimestamp = typeof publishedAt === 'string' ? Math.floor(Date.parse(publishedAt) / 1000) : NaN
  if (!Number.isFinite(publishTimestamp)) throw new Error(`npm latest ${name}@${version} has no valid publish time`)
  const enginesDsh = manifest.engines?.dsh
  if (typeof enginesDsh !== 'string' || enginesDsh.trim() === '') {
    throw new Error(`npm latest ${name}@${version} does not declare engines.dsh`)
  }
  return {
    version,
    enginesDsh,
    publishTimestamp,
    author: manifest.author,
    homepage: manifest.homepage,
    repository: manifest.repository,
    keywords: manifest.keywords,
  }
}

function localPreviewRelease(manifest, committedAt) {
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error(`${manifest.name} has no local version`)
  }
  if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh.trim() === '') {
    throw new Error(`${manifest.name} must declare engines.dsh`)
  }
  if (!Number.isFinite(committedAt)) throw new Error(`${manifest.name} has no valid git commit time`)
  return {
    version: manifest.version,
    enginesDsh: manifest.engines.dsh,
    publishTimestamp: Math.floor(committedAt),
    author: manifest.author,
    homepage: manifest.homepage,
    repository: manifest.repository,
    keywords: manifest.keywords,
  }
}

function sameLocalized(left, right) {
  return left?.en === right?.en && left?.zh === right?.zh
}

function publishedMetadataIssues(name, release) {
  const issues = []
  if (authorName(release.author) === undefined) {
    issues.push(`${name}: npm published manifest has no usable author; author is omitted from the unified entry`)
  }
  if (typeof release.homepage !== 'string' || release.homepage.trim() === '') {
    issues.push(`${name}: npm published manifest has no usable homepage; homepage is omitted from the unified entry`)
  }
  if (releaseRepositoryUrl(release) === undefined) {
    issues.push(`${name}: npm published manifest has no usable repository; repository is omitted from the unified entry`)
  }
  if (!Array.isArray(release.keywords)) {
    issues.push(`${name}: npm published manifest has no keywords array; keywords are omitted from the unified entry`)
  }
  return issues
}

/** Compare unified display metadata and release facts with the single-plugin index when one exists. */
function singleIndexIssues(entry, dir, release) {
  if (entry.singleIndex === undefined) return []
  const path = join(dir, entry.singleIndex)
  if (!existsSync(path)) return [`${entry.dir}/${entry.singleIndex} is missing`]
  let document
  try {
    document = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return [`${entry.dir}/${entry.singleIndex} is not valid JSON: ${error?.message ?? error}`]
  }
  const plugin = document?.plugins?.find(candidate => candidate?.name === entry.name)
  if (plugin === undefined) return [`${entry.dir}/${entry.singleIndex} has no entry for ${entry.name}`]
  const issues = []
  if (!sameLocalized(plugin.title, entry.title)) {
    issues.push(`${entry.dir}/${entry.singleIndex} title differs from the unified mapping for ${entry.name}`)
  }
  if (!sameLocalized(plugin.description, entry.description)) {
    issues.push(`${entry.dir}/${entry.singleIndex} description differs from the unified mapping for ${entry.name}`)
  }
  if (typeof plugin.metadata?.category === 'string' && plugin.metadata.category !== entry.category) {
    issues.push(`${entry.dir}/${entry.singleIndex} category ${plugin.metadata.category} differs from unified category ${entry.category}`)
  }
  const version = plugin.versions?.[0]
  if (version?.version !== release.version) {
    issues.push(`${entry.dir}/${entry.singleIndex} version ${version?.version} differs from npm latest ${release.version}`)
  }
  if (version?.publishTimestamp !== release.publishTimestamp) {
    issues.push(`${entry.dir}/${entry.singleIndex} publishTimestamp ${version?.publishTimestamp} differs from npm publish time ${release.publishTimestamp}`)
  }
  if (version?.engines?.dsh !== release.enginesDsh) {
    issues.push(`${entry.dir}/${entry.singleIndex} engines.dsh ${version?.engines?.dsh} differs from npm latest ${release.enginesDsh}`)
  }
  return issues
}

async function loadDshServices(installDir, { needAppBoot = true } = {}) {
  if (typeof installDir !== 'string' || installDir.trim() === '') {
    throw new Error('DSH_INSTALL_DIR is not set')
  }
  const require_ = createRequire(join(installDir, 'package.json'))
  let parser
  try {
    parser = await import(pathToFileURL(require_.resolve('@deepseek-ai/dsh-plugin-market-index')).href)
  } catch (error) {
    throw new Error(`could not load @deepseek-ai/dsh-plugin-market-index from DSH: ${error?.message ?? error}`)
  }
  if (typeof parser.parseMarketIndex !== 'function') {
    throw new Error('@deepseek-ai/dsh-plugin-market-index does not export parseMarketIndex')
  }
  let appBoot
  if (needAppBoot) {
    try {
      appBoot = await import(pathToFileURL(require_.resolve('@deepseek-ai/dsh-app-boot')).href)
    } catch (error) {
      throw new Error(`could not load @deepseek-ai/dsh-app-boot from DSH: ${error?.message ?? error}`)
    }
    if (typeof appBoot.evaluatePluginCompatibility !== 'function' || typeof appBoot.getDshRuntimeVersion !== 'function') {
      throw new Error('@deepseek-ai/dsh-app-boot does not export the compatibility helpers')
    }
  }
  return { parser, appBoot }
}

function compatibilityIssues(plugins, appBoot, targetVersion) {
  const issues = []
  for (const plugin of plugins) {
    const release = plugin.versions[0]
    const result = appBoot.evaluatePluginCompatibility(
      { name: plugin.name, version: release.version, engines: { dsh: release.engines.dsh } },
      {},
      targetVersion,
    )
    if (result !== undefined) {
      issues.push(
        `${plugin.name}@${release.version} is not compatible with target DSH ${targetVersion}: ` +
          JSON.stringify(result.requirements),
      )
    }
  }
  return issues
}

/** Write all generated artifacts into a same-volume staging directory. */
export function writeStagedArtifacts({ stageDir, indexContent, icons, markerContent }) {
  const iconsDir = join(stageDir, 'icons')
  mkdirSync(iconsDir, { recursive: true })
  writeFileSync(join(stageDir, 'index.json'), indexContent, 'utf8')
  writeFileSync(join(stageDir, '.nojekyll'), '', 'utf8')
  for (const icon of icons) {
    if (basename(icon.target) !== icon.target) throw new Error(`unsafe icon target: ${icon.target}`)
    copyFileSync(icon.source, join(iconsDir, icon.target))
  }
  if (markerContent !== undefined) {
    writeFileSync(join(stageDir, '.unvalidated-build'), markerContent, 'utf8')
  }
}

/**
 * Replace icons/, index.json, .nojekyll and the unvalidated marker as one
 * transaction. Every existing target is moved aside first and restored if a
 * later rename fails. A staged marker replaces the old marker; no staged
 * marker removes an old marker in the same transaction.
 */
export function commitMarketArtifacts({ root, stageDir, ops = defaultCommitIo }) {
  const stagedMarker = join(stageDir, '.unvalidated-build')
  const markerTarget = ops.existsSync(stagedMarker)
    ? {
        name: '.unvalidated-build',
        action: 'replace',
        staged: stagedMarker,
        final: join(root, '.unvalidated-build'),
        backup: join(stageDir, 'backup-unvalidated-build'),
      }
    : {
        name: '.unvalidated-build',
        action: 'remove',
        final: join(root, '.unvalidated-build'),
        backup: join(stageDir, 'backup-unvalidated-build'),
      }
  const targets = [
    { name: 'icons', staged: join(stageDir, 'icons'), final: join(root, 'icons'), backup: join(stageDir, 'backup-icons') },
    { name: 'index.json', staged: join(stageDir, 'index.json'), final: join(root, 'index.json'), backup: join(stageDir, 'backup-index.json') },
    { name: '.nojekyll', staged: join(stageDir, '.nojekyll'), final: join(root, '.nojekyll'), backup: join(stageDir, 'backup-nojekyll') },
    markerTarget,
  ]
  const committed = []
  const restore = item => {
    if (item.movedNew && ops.existsSync(item.final)) ops.rmSync(item.final, { recursive: true, force: true })
    if (item.movedOld && ops.existsSync(item.backup)) ops.renameSync(item.backup, item.final)
  }
  for (const target of targets) {
    let movedOld = false
    let movedNew = false
    try {
      if (target.action === 'remove') {
        if (!ops.existsSync(target.final)) continue
        ops.renameSync(target.final, target.backup)
        movedOld = true
        committed.push({ ...target, movedOld, movedNew: false })
        continue
      }
      if (!ops.existsSync(target.staged)) throw new Error(`staged artifact is missing: ${target.name}`)
      const hadOld = ops.existsSync(target.final)
      if (hadOld) {
        ops.renameSync(target.final, target.backup)
        movedOld = true
      }
      ops.renameSync(target.staged, target.final)
      movedNew = true
      committed.push({ ...target, movedOld, movedNew })
    } catch (error) {
      let rollbackError
      try {
        restore({ ...target, movedOld, movedNew })
      } catch (failure) {
        rollbackError = failure
      }
      for (const item of committed.reverse()) {
        try {
          restore(item)
        } catch (failure) {
          rollbackError = rollbackError ?? failure
        }
      }
      if (rollbackError !== undefined) {
        error.rollbackError = rollbackError
        error.preserveStage = true
      }
      throw error
    }
  }
}

/**
 * Stage generated artifacts and commit them. A normal commit failure is rolled
 * back and its stage is cleaned up. If rollback itself fails, preserve the
 * stage and its backups for manual recovery and report the secondary failure.
 */
export function commitStagedMarket({
  root,
  stageDir,
  indexContent,
  icons,
  markerContent,
  commit = commitMarketArtifacts,
  reportError = message => console.error(message),
}) {
  let preserveStage = false
  try {
    writeStagedArtifacts({ stageDir, indexContent, icons, markerContent })
    try {
      commit({ root, stageDir })
    } catch (error) {
      if (error?.rollbackError !== undefined || error?.preserveStage === true) {
        preserveStage = true
        const detail = error.rollbackError?.message ?? String(error.rollbackError ?? 'unknown rollback failure')
        reportError(
          `rollback failed while committing market artifacts: ${detail}; recovery stage preserved at ${stageDir}`,
        )
      }
      throw error
    }
  } finally {
    if (!preserveStage) rmSync(stageDir, { recursive: true, force: true })
  }
}

/** Atomically write one preview file in its destination directory. */
export function writeFileAtomic(target, content) {
  const dir = dirname(target)
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, `.${basename(target)}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(temp, content, 'utf8')
    renameSync(temp, target)
  } finally {
    rmSync(temp, { force: true })
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env)
  if (options.help) {
    printHelp()
    return { help: true }
  }

  const offline = options.offline
  const warnings = []
  const gateIssues = []
  const icons = []
  const plugins = []

  if (offline) {
    console.warn('offline preview: local manifest versions and git commit times are used; this is not npm-published data')
  }

  for (const entry of PLUGINS) {
    const dir = join(WORKSPACE, entry.dir)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (manifest.name !== entry.name) {
      throw new Error(`${entry.dir}/package.json names ${manifest.name}, expected ${entry.name}`)
    }
    const commit = git(entry.dir, 'rev-parse', 'HEAD')
    const committedAt = Number(git(entry.dir, 'log', '-1', '--format=%ct'))
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`unexpected commit id for ${entry.dir}: ${commit}`)
    if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh.trim() === '') {
      throw new Error(`${entry.dir}/package.json must declare engines.dsh`)
    }
    if (manifest.dsh?.bundle?.patch === undefined) {
      throw new Error(`${entry.dir}/package.json must declare dsh.bundle.patch`)
    }
    if (git(entry.dir, 'status', '--porcelain', '--', entry.iconSource) !== '') {
      throw new Error(`${entry.dir}/${entry.iconSource} has uncommitted changes; commit and publish it before rebuilding the market index`)
    }

    let release
    if (offline) {
      release = localPreviewRelease(manifest, committedAt)
    } else {
      release = await publishedRelease(manifest.name, { registry: options.registry })
      if (release.version !== manifest.version) {
        const message =
          `${manifest.name} local version ${manifest.version} is not published; npm dist-tags.latest is ` +
          `${release.version}. The index keeps the published version.`
        warnings.push(message)
        gateIssues.push(message)
      }
      if (release.enginesDsh.trim() !== manifest.engines.dsh.trim()) {
        const message =
          `${manifest.name} local engines.dsh ${manifest.engines.dsh} differs from published ` +
          `${release.version} engines.dsh ${release.enginesDsh}; the index keeps the published range.`
        warnings.push(message)
        gateIssues.push(message)
      }
      for (const issue of singleIndexIssues(entry, dir, release)) {
        warnings.push(issue)
        gateIssues.push(issue)
      }
      for (const issue of publishedMetadataIssues(manifest.name, release)) {
        warnings.push(issue)
        gateIssues.push(issue)
      }
    }

    icons.push({ source: join(dir, entry.iconSource), target: entry.iconTarget })
    const author = authorName(release.author)
    const homepage = typeof release.homepage === 'string' && release.homepage.trim() !== ''
      ? release.homepage
      : undefined
    const repository = releaseRepositoryUrl(release)
    const keywords = Array.isArray(release.keywords) ? release.keywords : undefined
    plugins.push({
      name: manifest.name,
      title: entry.title,
      description: entry.description,
      icon: `icons/${entry.iconTarget}`,
      ...(author !== undefined ? { author } : {}),
      ...(homepage !== undefined ? { homepage } : {}),
      ...(repository !== undefined ? { repository: { url: repository } } : {}),
      metadata: {
        category: entry.category,
        ...(keywords !== undefined ? { keywords } : {}),
      },
      versions: [
        {
          version: release.version,
          publishTimestamp: release.publishTimestamp,
          source: { type: 'npm' },
          engines: { dsh: release.enginesDsh },
        },
      ],
    })
  }

  const index = {
    format: 1,
    title: { en: 'lizhijie429 DSH plugins', zh: 'lizhijie429 的 DSH 插件' },
    description: {
      en: 'Bundles published by lizhijie429 for DeepSeek Harness: task notifications, workspace hygiene, commit/push privacy checks and runtime verification.',
      zh: 'lizhijie429 发布的 DeepSeek Harness 插件：任务通知、工作区卫生、提交推送隐私检查与运行时验证。',
    },
    metadata: INDEX_METADATA,
    plugins,
  }

  if (!options.skipParser) {
    let dsh
    try {
      dsh = await loadDshServices(env.DSH_INSTALL_DIR, { needAppBoot: !offline })
    } catch (error) {
      throw new Error(
        `${error?.message ?? error}\nFormat-1 validation is fail-closed. Set DSH_INSTALL_DIR and run through the DSH runtime ` +
          '(npm run build uses DSH_NODE_EXECUTABLE when available), or pass --skip-parser for an explicitly unvalidated build.',
      )
    }
    try {
      dsh.parser.parseMarketIndex(index, INDEX_URL)
      console.log('validated with @deepseek-ai/dsh-plugin-market-index')
    } catch (error) {
      throw new Error(`index failed validation: ${error?.message ?? error}`)
    }
    if (!offline) {
      const targetVersion = options.targetDsh ?? dsh.appBoot.getDshRuntimeVersion()
      const targetSource = options.targetDsh === undefined ? 'installed DSH runtime' : '--target-dsh'
      console.log(
        `DSH compatibility target: ${targetVersion} (${targetSource}); plugin versions come from npm dist-tags.latest, not from the DSH npm tag`,
      )
      for (const issue of compatibilityIssues(plugins, dsh.appBoot, targetVersion)) {
        warnings.push(issue)
        gateIssues.push(issue)
      }
    }
  } else {
    console.warn('WARNING: --skip-parser explicitly bypasses DSH format-1 validation and target compatibility checks')
    if (!offline) warnings.push('DSH format-1 validation and target compatibility checks were skipped with --skip-parser.')
  }

  if (options.strictRelease) {
    if (gateIssues.length > 0) {
      throw new Error(`release gate failed:\n${gateIssues.map(issue => `- ${issue}`).join('\n')}`)
    }
  } else {
    for (const warning of warnings) console.warn(`warning: ${warning}`)
  }

  const indexContent = `${JSON.stringify(index, null, 2)}\n`

  if (offline) {
    writeFileAtomic(options.out, indexContent)
    console.log(
      `wrote offline preview ${relative(ROOT, options.out) || options.out} ` +
        '(local manifests + commit timestamps; not publishable data; formal artifacts untouched)',
    )
    return { index, output: options.out, offline: true }
  }

  const stageDir = mkdtempSync(join(ROOT, '.market-stage-'))
  const markerContent = options.skipParser
    ? `${JSON.stringify({
        warning: 'This index was built with --skip-parser and has not been validated by DSH. Rebuild with validation before committing or publishing.',
        skippedAt: new Date().toISOString(),
      }, null, 2)}\n`
    : undefined
  commitStagedMarket({ root: ROOT, stageDir, indexContent, icons, markerContent })

  if (options.skipParser) {
    console.warn('WARNING: wrote .unvalidated-build; do not commit or publish this index until a validated rebuild succeeds')
  }

  console.log(`wrote index.json with ${plugins.length} plugins:`)
  for (const plugin of plugins) console.log(`  ${plugin.name}@${plugin.versions[0].version}`)
  console.log(`serve it over https and subscribe to ${INDEX_URL}`)
  return { index, output: INDEX_PATH, offline: false, warnings, gateIssues }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : undefined
const modulePath = resolve(fileURLToPath(import.meta.url))
const isMain = entry !== undefined && (process.platform === 'win32'
  ? entry.toLowerCase() === modulePath.toLowerCase()
  : entry === modulePath)
if (isMain) {
  main().catch(error => {
    console.error(`market build failed: ${error?.message ?? error}`)
    process.exitCode = 1
  })
}
