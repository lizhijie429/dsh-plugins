#!/usr/bin/env node
/**
 * Regenerate index.json — the unified DSH plugin market index (format 1) for
 * lizhijie429's plugins, served from GitHub Pages.
 *
 *   npm run build
 *
 * The version each entry lists is the one npm's `dist-tags.latest` points at, so
 * the index never offers a version that cannot be installed. `engines.dsh`,
 * publish time, author, homepage, repository and keywords come from that
 * published manifest too. Run it after publishing; a local version that differs
 * from npm latest is reported and the entry keeps listing npm latest. The icon
 * is copied from the source repository only when that icon file has no
 * uncommitted changes.
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const WORKSPACE = dirname(ROOT)
const ICONS = join(ROOT, 'icons')
const INDEX_URL = 'https://lizhijie429.github.io/dsh-plugins/index.json'
const OFFLINE = process.argv.includes('--offline')

/** Display copy per plugin; every other field comes from the repository. */
const PLUGINS = [
  {
    dir: 'dsh-task-notifier',
    iconSource: 'assets/plugin-icon.svg',
    iconTarget: 'task-notifier.svg',
    category: 'notify',
    title: { en: 'DSH Task Notifier', zh: 'DSH 任务通知' },
    description: {
      en: 'Turns DSH turn outcomes, pending approvals, questions and plan reviews into desktop notifications (Windows toasts branded as DSH, with reminders and sound), and auto-continues after failed network or model requests.',
      zh: '把 DSH 任务结果、待审批、提问与计划审查变成桌面通知（Windows Toast 使用 DSH 图标与名称，含重复提醒与提示音），并在网络或模型请求失败后自动发送「继续」。',
    },
  },
  {
    dir: 'dsh-root-temp-guard',
    iconSource: 'assets/icon.svg',
    iconTarget: 'root-temp-guard.svg',
    category: 'tools',
    title: { en: 'DSH Root Temp Guard', zh: 'DSH 根目录临时文件守卫' },
    description: {
      en: 'Blocks tool calls that create temporary files or directories in the workspace root, creates the unified temp directory and adds it to .gitignore when missing, moves new root-level temp entries into tmp/_quarantine at turn end, and ships a graphical settings page with live saves.',
      zh: '拦截在仓库根目录创建临时文件或目录的工具调用；缺少统一临时目录时自动创建并写入 .gitignore，在回合结束时把新增的根目录临时项移入 tmp/_quarantine，并提供保存即生效的图形化设置页。',
    },
  },
  {
    dir: 'dsh-push-privacy-guard',
    iconSource: 'icon.svg',
    iconTarget: 'push-privacy-guard.svg',
    category: 'security',
    title: { en: 'Push Privacy Guard', zh: '提交推送隐私检查' },
    description: {
      en: 'Checks git commit and push for local paths, user information, API keys and secrets before upload; blocks unapproved content, asks the user through the DSH approval UI, and keeps approved items in a manageable whitelist.',
      zh: '提交/推送前扫描本地路径、用户信息、API Key、私钥等敏感信息；未授权内容不会上传，命中时通过 DSH 审批面板请求一次性授权，授权项进入可管理的白名单。',
    },
  },
  {
    dir: 'dsh-plugin-runtime-gate',
    iconSource: 'assets/icon.svg',
    iconTarget: 'runtime-gate.svg',
    category: 'dev',
    title: { en: 'DSH Runtime Gate', zh: 'DSH 运行时门禁' },
    description: {
      en: 'Installs DSH plugins in an isolated temporary profile with a loopback mock LLM, verifies activation, hooks, tool round-trips and author scenarios, and emits hash-bound receipts and a compatibility matrix.',
      zh: '在隔离的临时 DSH profile 中安装并运行插件，用回环 Mock LLM 验证激活、Hook、工具往返与作者场景，并输出哈希绑定收据与兼容性矩阵。',
    },
  },
]

const INDEX_METADATA = {
  categories: {
    notify: { title: { en: 'Notifications', zh: '通知提醒' } },
    tools: { title: { en: 'Tools & workspaces', zh: '工具与工作区' } },
    security: { title: { en: 'Security & privacy', zh: '安全与隐私' } },
    dev: { title: { en: 'Development & verification', zh: '开发与验证' } },
  },
  labels: {},
  sortKeys: {},
}

function git(dir, ...args) {
  return execFileSync('git', ['-C', join(WORKSPACE, dir), ...args], { encoding: 'utf8' }).trim()
}

function repositoryUrl(value) {
  return String(value)
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/#.*$/, '')
}

function authorName(value) {
  if (typeof value === 'string') return value
  if (value && typeof value.name === 'string') return value.name
  return undefined
}

/** The published version of a package: `latest` tag, its manifest, its publish time. */
async function publishedRelease(name) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`npm registry answered ${response.status} for ${name}`)
  const document = await response.json()
  const version = document['dist-tags']?.latest
  if (typeof version !== 'string' || version === '') {
    throw new Error(`npm has no dist-tags.latest for ${name}`)
  }
  const publishedAt = document.time?.[version]
  const manifest = document.versions?.[version] ?? {}
  return {
    version,
    enginesDsh: manifest.engines?.dsh,
    publishTimestamp: publishedAt ? Math.round(Date.parse(publishedAt) / 1000) : undefined,
    author: manifest.author,
    homepage: manifest.homepage,
    repository: manifest.repository,
    keywords: manifest.keywords,
  }
}

const plugins = []
for (const entry of PLUGINS) {
  const dir = join(WORKSPACE, entry.dir)
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const commit = git(entry.dir, 'rev-parse', 'HEAD')
  const committedAt = Number(git(entry.dir, 'log', '-1', '--format=%ct'))

  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`unexpected commit id for ${entry.dir}: ${commit}`)
  if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh.trim() === '') {
    throw new Error(`${entry.dir}/package.json must declare engines.dsh`)
  }
  if (manifest.dsh?.bundle?.patch === undefined) {
    throw new Error(`${entry.dir}/package.json must declare dsh.bundle.patch`)
  }

  let release
  if (OFFLINE) {
    release = {
      version: manifest.version,
      enginesDsh: manifest.engines.dsh,
      publishTimestamp: committedAt,
      author: manifest.author,
      homepage: manifest.homepage,
      repository: manifest.repository,
      keywords: manifest.keywords,
    }
  } else {
    release = await publishedRelease(manifest.name)
    if (release.version !== manifest.version) {
      console.warn(
        `warning: ${manifest.name} declares ${manifest.version} but npm latest is ${release.version}; listing ${release.version}`,
      )
    }
  }

  // Every published field comes from the npm release manifest; only the
  // authored display copy above is local. The icon is a repository asset, so
  // refuse to copy an uncommitted working-tree version into the market index.
  if (git(entry.dir, 'status', '--porcelain', '--', entry.iconSource) !== '') {
    throw new Error(`${entry.dir}/${entry.iconSource} has uncommitted changes; commit and publish it before rebuilding the market index`)
  }
  mkdirSync(ICONS, { recursive: true })
  copyFileSync(join(dir, entry.iconSource), join(ICONS, entry.iconTarget))

  const releaseRepository = release.repository?.url ?? release.repository ?? manifest.repository?.url ?? manifest.repository
  plugins.push({
    name: manifest.name,
    title: entry.title,
    description: entry.description,
    icon: `icons/${entry.iconTarget}`,
    author: authorName(release.author ?? manifest.author),
    homepage: release.homepage ?? manifest.homepage,
    repository: { url: repositoryUrl(releaseRepository) },
    metadata: {
      category: entry.category,
      keywords: release.keywords ?? manifest.keywords ?? [],
    },
    versions: [
      {
        version: release.version,
        publishTimestamp: release.publishTimestamp ?? committedAt,
        source: { type: 'npm' },
        engines: { dsh: release.enginesDsh ?? manifest.engines.dsh },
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

// Validate with the same parser DSH itself uses when it reads an index. Resolving
// that module out of a packaged Desktop install is best effort: app.asar needs an
// Electron runtime (`ELECTRON_RUN_AS_NODE=1`), so a plain Node launch cannot load
// it. An unavailable parser only skips validation; a parser that loads and
// rejects the index still fails the build.
const installDir = process.env.DSH_INSTALL_DIR
if (installDir) {
  let validator
  try {
    const require_ = createRequire(join(installDir, 'package.json'))
    validator = await import(
      pathToFileURL(require_.resolve('@deepseek-ai/dsh-plugin-market-index')).href
    )
  } catch (error) {
    console.warn(
      `warning: could not load @deepseek-ai/dsh-plugin-market-index (${error?.message ?? error}); ` +
        'skipped format-1 validation. Run through the DSH runtime with ELECTRON_RUN_AS_NODE=1 to validate.',
    )
  }
  if (validator !== undefined) {
    try {
      validator.parseMarketIndex(index, INDEX_URL)
      console.log('validated with @deepseek-ai/dsh-plugin-market-index')
    } catch (error) {
      throw new Error(`index failed validation: ${error?.message ?? error}`)
    }
  }
} else {
  console.warn('DSH_INSTALL_DIR is unset: skipped format-1 validation')
}

writeFileSync(join(ROOT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
writeFileSync(join(ROOT, '.nojekyll'), '', 'utf8')

console.log(`wrote index.json with ${plugins.length} plugins:`)
for (const plugin of plugins) console.log(`  ${plugin.name}@${plugin.versions[0].version}`)
console.log(`serve it over https and subscribe to ${INDEX_URL}`)
