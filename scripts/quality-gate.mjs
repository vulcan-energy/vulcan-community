#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Community-owned static-analysis ratchet. Both the runner and its baseline live in this
// repository so every checkout enforces the same floor.
// Existing debt is allowed; a regression in any recorded metric is not.
//
//   node scripts/quality-gate.mjs            # report movement; invalid reports still fail
//   node scripts/quality-gate.mjs --enforce  # fail if any metric worsened
//   node scripts/quality-gate.mjs --update   # lower the baseline to current results

import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET = {
  eslintRoot: '.',
  doctorRoot: 'packages/geometry-editor',
  baseline: 'quality-baseline.json',
}

function runJson(cmd, args, cwd) {
  // Both tools exit non-zero when they find problems, which is the normal case here, so
  // status is ignored and only unparseable output is treated as a runner failure.
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout.trim()) {
        reject(new Error(`${cmd} produced no output in ${cwd}: ${stderr || error.message}`))
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch (parseError) {
        reject(parseError)
      }
    })
    child.stdin.end()
  })
}

// ESLint and React Doctor run concurrently. Every run is awaited before a failure is thrown,
// so none is left running after the gate exits.
async function all(runs) {
  const settled = await Promise.allSettled(runs)
  const failure = settled.find(({ status }) => status === 'rejected')
  if (failure) throw failure.reason
  return settled.map(({ value }) => value)
}

async function measureEslint(root) {
  const results = await runJson('npx', ['eslint', '.', '-f', 'json'], join(REPO_ROOT, root))
  if (!Array.isArray(results)) {
    throw new Error('quality-gate: eslint output must be a JSON array')
  }
  let errors = 0
  let warnings = 0
  let filesWithProblems = 0
  const byRule = {}
  for (const result of results) {
    if (result.messages.length > 0) filesWithProblems += 1
    for (const message of result.messages) {
      const rule = message.ruleId ?? '(no rule)'
      byRule[rule] = (byRule[rule] ?? 0) + 1
      if (message.severity === 2) errors += 1
      else warnings += 1
    }
  }
  return { errors, warnings, filesWithProblems, byRule }
}

async function measureReactDoctor(root) {
  const report = await runJson(
    'npx',
    ['react-doctor', '--json', '--no-dead-code', '-y', '.'],
    join(REPO_ROOT, root),
  )
  if (!report || typeof report !== 'object' || !report.summary || typeof report.summary !== 'object') {
    throw new Error('quality-gate: react-doctor output is missing summary')
  }
  if (!Array.isArray(report.diagnostics)) {
    throw new Error('quality-gate: react-doctor output is missing diagnostics')
  }
  const summary = report.summary
  const byRule = {}
  for (const diagnostic of report.diagnostics) {
    const rule = diagnostic.rule ?? '(no rule)'
    byRule[rule] = (byRule[rule] ?? 0) + 1
  }
  return {
    score: summary.score,
    errors: summary.errorCount,
    warnings: summary.warningCount,
    affectedFiles: summary.affectedFileCount,
    byRule,
  }
}

// Score rises as quality improves; every other metric falls. Comparing in the wrong
// direction would make the gate celebrate a regression, so direction is explicit per key.
const METRICS = [
  ['eslint', 'errors', 'lower'],
  ['eslint', 'warnings', 'lower'],
  ['reactDoctor', 'errors', 'lower'],
  ['reactDoctor', 'warnings', 'lower'],
  ['reactDoctor', 'score', 'higher'],
]

const RULE_GROUPS = ['eslint', 'reactDoctor']

function validateSnapshot(snapshot, label) {
  for (const [group, key] of METRICS) {
    const value = snapshot?.[group]?.[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(
        `quality-gate: ${label} metric ${group}.${key} must be a finite number; received ${String(value)}`,
      )
    }
  }
  for (const group of RULE_GROUPS) {
    const byRule = snapshot?.[group]?.byRule
    if (!byRule || typeof byRule !== 'object' || Array.isArray(byRule)) {
      throw new Error(`quality-gate: ${label} metric ${group}.byRule must be an object`)
    }
    for (const [rule, count] of Object.entries(byRule)) {
      if (typeof count !== 'number' || !Number.isFinite(count)) {
        throw new Error(
          `quality-gate: ${label} metric ${group}.byRule.${rule} must be a finite number; received ${String(count)}`,
        )
      }
    }
  }
}

function compare(baseline, current) {
  const regressions = []
  const improvements = []
  for (const [group, key, better] of METRICS) {
    const was = baseline[group][key]
    const now = current[group][key]
    if (was === now) continue
    const worse = better === 'lower' ? now > was : now < was
    const entry = { label: `${group}.${key}`, was, now }
    if (worse) regressions.push(entry)
    else improvements.push(entry)
  }
  for (const group of RULE_GROUPS) {
    const rules = new Set([
      ...Object.keys(baseline[group].byRule),
      ...Object.keys(current[group].byRule),
    ])
    for (const rule of rules) {
      const was = baseline[group].byRule[rule] ?? 0
      const now = current[group].byRule[rule] ?? 0
      if (was === now) continue
      const entry = { label: `${group}.byRule.${rule}`, was, now }
      if (now > was) regressions.push(entry)
      else improvements.push(entry)
    }
  }
  return { regressions, improvements }
}

const flags = process.argv.slice(2)
const unknownFlags = flags.filter((flag) => flag !== '--enforce' && flag !== '--update')
if (unknownFlags.length > 0) {
  console.error('Usage: quality-gate.mjs [--enforce] [--update]')
  process.exit(2)
}
const enforce = flags.includes('--enforce')
const update = flags.includes('--update')

console.log('quality-gate: community')
const [eslint, reactDoctor] = await all([
  measureEslint(TARGET.eslintRoot),
  measureReactDoctor(TARGET.doctorRoot),
])
const current = { eslint, reactDoctor }
validateSnapshot(current, 'current')

console.log(
  `  eslint        ${current.eslint.errors} errors, ${current.eslint.warnings} warnings ` +
    `across ${current.eslint.filesWithProblems} files (${TARGET.eslintRoot})`,
)
console.log(
  `  react-doctor  score ${current.reactDoctor.score}, ${current.reactDoctor.errors} errors, ` +
    `${current.reactDoctor.warnings} warnings across ${current.reactDoctor.affectedFiles} files ` +
    `(${TARGET.doctorRoot})`,
)

const baselinePath = join(REPO_ROOT, TARGET.baseline)

if (update) {
  const next = {
    recorded: new Date().toISOString().slice(0, 10),
    note:
      'Recorded by scripts/quality-gate.mjs. Counts are a ratchet, not a target: they exist ' +
      'so new problems are visible against a known floor, and are expected to fall.',
    eslintRoot: TARGET.eslintRoot,
    doctorRoot: TARGET.doctorRoot,
    eslint: {
      errors: current.eslint.errors,
      warnings: current.eslint.warnings,
      filesWithProblems: current.eslint.filesWithProblems,
      byRule: current.eslint.byRule,
    },
    reactDoctor: {
      score: current.reactDoctor.score,
      errors: current.reactDoctor.errors,
      warnings: current.reactDoctor.warnings,
      affectedFiles: current.reactDoctor.affectedFiles,
      byRule: current.reactDoctor.byRule,
    },
  }
  writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`)
  console.log(`  baseline written to ${TARGET.baseline}`)
  process.exit(0)
}

if (!existsSync(baselinePath)) {
  const message = `quality-gate: no baseline at ${TARGET.baseline}; run with --update to record one`
  if (enforce) {
    console.error(message)
    process.exit(1)
  }
  console.log(message)
  process.exit(0)
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
validateSnapshot(baseline, 'baseline')
const { regressions, improvements } = compare(baseline, current)

for (const { label, was, now } of improvements) {
  console.log(`  improved  ${label}: ${was} -> ${now}`)
}
for (const { label, was, now } of regressions) {
  console.log(`  WORSE     ${label}: ${was} -> ${now}`)
}
if (regressions.length === 0 && improvements.length === 0) {
  console.log('  unchanged against baseline')
}

if (improvements.length > 0 && regressions.length === 0) {
  console.log('  run: node scripts/quality-gate.mjs --update  to lower the ratchet')
}

if (regressions.length > 0 && enforce) {
  console.error('quality-gate: refusing — static analysis got worse against the recorded baseline')
  process.exit(1)
}
process.exit(0)
