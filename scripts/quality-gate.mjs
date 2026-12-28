#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Static-analysis gate: ESLint and React Doctor, pass/fail, no baseline. Any finding fails.
// The rules each tool checks live in its own config (eslint.config.js, doctor.config.jsonc).
//
//   node scripts/quality-gate.mjs
//
// With LINT_BASE (a commit; a pull request sets it), ESLint checks only the files changed since it, as each of its
// rules reads one file. It checks every file when a config, a rule's word list or a package manifest changed. React
// Doctor always checks them all: some of its rules follow an import into another file.

import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    })
  })
}

const LINT_RULES = /(^|\/)(eslint\.config\.\w+|quality-gate\.mjs|synonyms\.json|package(-lock)?\.json)$/

// The absolute paths ESLint checks, or null for the whole tree.
export function changedFiles(base, cwd) {
  if (!base) return null
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).split('\n').filter(Boolean)
  const [root] = git('rev-parse', '--show-toplevel')
  const changed = [...git('diff', '--name-only', '--no-renames', base), ...git('ls-files', '--others', '--exclude-standard', '--full-name', root)]
  if (changed.some((path) => LINT_RULES.test(path))) return null
  return changed.filter((path) => /\.[cm]?[jt]sx?$/.test(path)).map((path) => join(root, path)).filter((path) => existsSync(path))
}

async function eslint({ args: allArgs, cwd }) {
  let args = allArgs
  const changed = changedFiles(process.env.LINT_BASE, cwd)
  if (changed) {
    // The last argument is the tree.
    const tree = resolve(cwd, allArgs.at(-1))
    const files = changed.map((path) => relative(tree, path)).filter((path) => !path.startsWith('..'))
    console.log(`quality-gate: ESLint checks the ${files.length} changed files in ${tree}`)
    if (files.length === 0) return []
    args = [...allArgs.slice(0, -1), '--no-warn-ignored', ...files.map((path) => join(allArgs.at(-1), path))]
  }
  const { code, stdout, stderr } = await run('npx', ['eslint', ...args, '--max-warnings', '0'], cwd)
  return code === 0 ? [] : [`eslint ${args.join(' ')} (exit ${code})\n${stdout}${stderr}`]
}

async function reactDoctor(cwd) {
  const { stdout, stderr } = await run('npx', ['react-doctor', '--json', '--no-dead-code', '--no-telemetry', '-y', '.'], cwd)
  let report
  try {
    report = JSON.parse(stdout)
  } catch {
    return [`react-doctor printed no JSON report in ${cwd}\n${stdout}${stderr}`]
  }
  if (report.error) return [`react-doctor failed in ${cwd}: ${JSON.stringify(report.error)}`]
  if (!Array.isArray(report.diagnostics)) return [`react-doctor report has no diagnostics list in ${cwd}`]
  // A lint pass that crashed still reports ok and no diagnostics; only the project's skipped checks say so.
  if (!Array.isArray(report.projects) || report.projects.length === 0) return [`react-doctor scanned no project in ${cwd}`]
  const skipped = report.projects.filter(
    (p) => (p.skippedChecks ?? []).length > 0 || Object.keys(p.skippedCheckReasons ?? {}).length > 0,
  )
  if (skipped.length > 0) {
    return skipped.map((p) => `react-doctor skipped checks in ${p.directory ?? cwd}: ${JSON.stringify({ skippedChecks: p.skippedChecks, skippedCheckReasons: p.skippedCheckReasons })}`)
  }
  return report.diagnostics.map(
    (d) => `react-doctor ${d.filePath}:${d.line}:${d.column} ${d.plugin}/${d.rule}: ${d.message}`,
  )
}

// eslintRuns: [{ args, cwd }]; doctorRoot: the directory React Doctor scans. Exits the process.
export async function runGate(label, eslintRuns, doctorRoot) {
  console.log(`quality-gate: ${label}`)
  const results = await Promise.all([...eslintRuns.map(eslint), reactDoctor(doctorRoot)])
  const findings = results.flat()
  for (const finding of findings) console.error(finding)
  if (findings.length > 0) {
    console.error(`quality-gate: ${label} FAILED (${findings.length} reported)`)
    process.exit(1)
  }
  console.log(`quality-gate: ${label} passed (eslint and react-doctor report nothing)`)
  process.exit(0)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 2) {
    console.error('Usage: quality-gate.mjs')
    process.exit(2)
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  await runGate('community', [{ args: ['.'], cwd: root }], join(root, 'packages/geometry-editor'))
}
