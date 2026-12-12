import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const hook = resolve(root, 'packages/mcp-server/hooks/pre-synapse-onboarding.sh')
const fixture = mkdtempSync(join(tmpdir(), 'p7-t39-onboarding-'))
const projectRoot = join(fixture, 'project')
const synapseDir = join(projectRoot, '.synapse')
const markerPrefix = '/tmp/synapse-onboarded-p7-t39-test-koordinator-'
mkdirSync(synapseDir, { recursive: true })
writeFileSync(join(synapseDir, 'status.json'), JSON.stringify({ project: 'p7-t39-test', status: 'active' }))
writeFileSync(join(projectRoot, 'README.md'), 'test fixture')

function runHook(input, extraEnv = {}, mode = []) {
  const output = execFileSync('bash', [hook, ...mode], {
    cwd: projectRoot,
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectRoot, ...extraEnv },
    input: JSON.stringify(input),
    encoding: 'utf8',
  }).trim()
  return output ? JSON.parse(output) : null
}

try {
  const first = runHook({
    hook_event_name: 'PreToolUse',
    session_id: 'session-one',
    tool_input: { file_path: join(projectRoot, 'README.md') },
  })
  assert.match(first?.hookSpecificOutput?.additionalContext ?? '', /Du bist der KOORDINATOR/)
  assert.equal(
    runHook({
      hook_event_name: 'PreToolUse',
      session_id: 'session-one',
      tool_input: { file_path: join(projectRoot, 'README.md') },
    }),
    null,
    'same session should only receive coordinator onboarding once',
  )

  const second = runHook({
    hook_event_name: 'PreToolUse',
    session_id: 'session-two',
    tool_input: { file_path: join(projectRoot, 'README.md') },
  })
  assert.match(second?.hookSpecificOutput?.additionalContext ?? '', /Du bist der KOORDINATOR/)

  const specialist = runHook({
    hook_event_name: 'PreToolUse',
    session_id: 'specialist-session',
    tool_input: { file_path: join(projectRoot, 'README.md') },
  }, { SYNAPSE_AGENT_NAME: 'luna-1' })
  assert.equal(specialist, null, 'specialist identity must suppress coordinator onboarding')

  const wrapperMode = runHook({
    hook_event_name: 'PreToolUse',
    session_id: 'wrapper-mode-session',
    tool_input: { file_path: join(projectRoot, 'README.md') },
  }, { SYNAPSE_WRAPPER_MODE: '1' })
  assert.equal(wrapperMode, null, 'wrapper mode without an agent name must also suppress coordinator onboarding')

  const coordinatorAfterSpecialist = runHook({
    hook_event_name: 'PreToolUse',
    session_id: 'specialist-session',
    tool_input: { file_path: join(projectRoot, 'README.md') },
  })
  assert.match(
    coordinatorAfterSpecialist?.hookSpecificOutput?.additionalContext ?? '',
    /Du bist der KOORDINATOR/,
    'specialist must not consume the coordinator session marker',
  )

  assert.equal(runHook({ hook_event_name: 'PostToolUse', session_id: 'unknown' }), null)

  const subagent = runHook({
    hook_event_name: 'SubagentStart',
    agent_id: 'sub-test',
    cwd: projectRoot,
    subagent_prompt: 'original task',
  })
  assert.match(subagent?.updatedPrompt ?? '', /Rolle: subagent/)
  assert.match(subagent?.updatedPrompt ?? '', /original task/)

  const bin = join(fixture, 'bin')
  mkdirSync(bin)
  mkdirSync(join(projectRoot, 'packages', 'web-ui'), { recursive: true })
  writeFileSync(join(bin, 'curl'), [
    "#!/bin/sh",
    "cat >/dev/null",
    "for arg in \"$@\"; do",
    "  if printf '%s' \"$arg\" | grep -Fq '\"schreibt\":true' && printf '%s' \"$arg\" | grep -Fq 'packages/web-ui/datei.txt'; then",
    "    printf '%s\\n' '{\"success\":true,\"sperre\":{\"message\":\"Pin zuerst lesen\"}}'",
    "    exit 0",
    "  fi",
    "done",
    "printf '%s\\n' '{\"success\":true,\"werkzeug_regeln\":[{\"name\":\"Pfadregel\",\"content\":\"Voller Text\"}]}'",
  ].join('\n'), { mode: 0o755 })
  const hookEnv = {
    PATH: bin + ':' + process.env.PATH,
    SYNAPSE_API_URL: 'http://127.0.0.1:1',
    SYNAPSE_API_TOKEN: 'test-zugang',
    SYNAPSE_AGENT_TOKEN: 'sai_test',
    SYNAPSE_AGENT_NAME: 'claude-test',
  }
  const input = {
    hook_event_name: 'PreToolUse',
    cwd: projectRoot,
    tool_name: 'Bash',
    tool_input: { command: 'printf test > packages/web-ui/datei.txt' },
  }
  const bash = runHook(input, hookEnv, ['--werkzeug-regeln'])
  assert.equal(bash?.hookSpecificOutput?.permissionDecision, 'deny')
  assert.match(bash?.hookSpecificOutput?.permissionDecisionReason ?? '', /Pin zuerst lesen/)
  for (const command of ['cat packages/web-ui/datei.txt 2>/dev/null', 'sed -n 1p packages/web-ui/datei.txt 2>&1',
    'find packages/web-ui -name "*.tsx"', 'git diff -- packages/web-ui/datei.txt', 'jq . packages/web-ui/datei.txt']) {
    assert.equal(runHook({ ...input, tool_input: { command } }, hookEnv, ['--werkzeug-regeln'])?.hookSpecificOutput?.permissionDecision, undefined)
  }
  const parse = command => JSON.parse(execFileSync(process.execPath, [
    resolve(root, 'packages/mcp-server/hooks/claude-tool-pfade.cjs'), projectRoot,
  ], { input: JSON.stringify({ ...input, tool_input: { command } }), encoding: 'utf8' }))
  assert.equal(parse('cat packages/web-ui/datei.txt 2>/dev/null 2>&1').schreibt, false)
  const glob = parse('sed -i s/a/b/ packages/web-ui/*.tsx')
  assert.equal(glob.schreibt, true)
  assert.ok(glob.pfade.includes('packages/web-ui'))
  const konfig = join(fixture, 'synapse-konfig')
  const lokalesEnv = {
    ...hookEnv, SYNAPSE_KONFIG_DIR: konfig, TMPDIR: fixture, SYNAPSE_API_URL: '', SYNAPSE_API_TOKEN: '',
    SYNAPSE_AGENT_MCP_URL: '', SYNAPSE_AGENT_MCP_TOKEN: '', SYNAPSE_AGENT_KENNUNG: '', SYNAPSE_AGENT_TOKEN: '',
  }
  const ohneConfig = { ...input, session_id: 'regel-hook-ohne-zugang' }
  assert.match(runHook(ohneConfig, lokalesEnv, ['--werkzeug-regeln'])?.hookSpecificOutput?.additionalContext ?? '', /Regel-Hook inaktiv/)
  assert.equal(runHook(ohneConfig, lokalesEnv, ['--werkzeug-regeln']), null)
  mkdirSync(konfig)
  writeFileSync(join(konfig, 'config.json'), JSON.stringify({
    synapse_api_url: 'http://127.0.0.1:1', synapse_api_token: 'test-zugang', agent_kennung: 'sai_test',
  }))
  assert.equal(runHook(ohneConfig, lokalesEnv, ['--werkzeug-regeln'])?.hookSpecificOutput?.permissionDecision, 'deny')
  const mitBuild = { ...input, tool_input: { command: 'pnpm -C packages/web-ui build' } }
  const policy = { shell_build_lokal: { muster: [{ regex: '^pnpm\\s' }], message: 'Prüfcontainer prüft' } }
  const buildHinweis = execFileSync(process.execPath, [
    resolve(root, 'packages/mcp-server/hooks/claude-tool-pfade.cjs'), '--build-sperre',
  ], { input: JSON.stringify(mitBuild) + '\0' + JSON.stringify(policy), encoding: 'utf8' })
  assert.equal(buildHinweis, 'Prüfcontainer prüft')
  const { shellBuildMuster } = await import(pathToFileURL(resolve(root, 'packages/core/dist/services/shell-build-sperre.js')).href)
  const trifft = (command, muster = shellBuildMuster()) => muster.some(m => new RegExp(m.regex, 'iu').test(command))
  for (const command of ['pnpm build', 'pnpm -C packages/web-ui build:prod', 'pnpm exec tsc --noEmit',
    'vite build', 'node --test', 'node packages/core/tests/example.test.mjs', 'mise run test', 'mise run lint']) {
    assert.equal(trifft(command), true, command)
  }
  for (const command of ['rg build packages', 'git diff', 'pnpm install', 'node scripts/maintenance.mjs']) {
    assert.equal(trifft(command), false, command)
  }
  assert.equal(trifft('pnpm build', shellBuildMuster(['pnpm * lint'])), false)
  assert.equal(trifft('pnpm -C packages/web-ui lint', shellBuildMuster(['pnpm * lint'])), true)
  const read = runHook({ ...input, tool_name: 'Read', tool_input: { file_path: join(projectRoot, 'README.md') } },
    hookEnv, ['--werkzeug-regeln'])
  assert.match(read?.hookSpecificOutput?.additionalContext ?? '', /Pfadregel\nVoller Text/)
  assert.equal(read?.hookSpecificOutput?.permissionDecision, undefined)

  const { buildSpecialistPrompt } = await import(
    pathToFileURL(resolve(root, 'packages/agents/dist/prompts.js')).href
  )
  const prompt = buildSpecialistPrompt({
    name: 'luna-1',
    model: 'test-model',
    expertise: 'testing',
    task: 'verify onboarding',
    project: 'synapse',
  })
  const indexStatsCalls = prompt.match(/admin\(action: "index_stats"/g) ?? []
  assert.equal(indexStatsCalls.length, 1, 'specialist prompt must contain one index_stats call')
  assert.match(prompt, /admin\(action: "index_stats", project: "synapse", agent_id: "luna-1", role: "spezialist"\)/)
  assert.doesNotMatch(prompt, /admin\(action: "index_stats", project: "synapse", agent_id: "luna-1"\)/)
} finally {
  for (const session of ['session-one', 'session-two', 'specialist-session', 'wrapper-mode-session']) {
    rmSync(markerPrefix + session + '.marker', { force: true })
  }
  rmSync('/tmp/synapse-onboarded-p7-t39-test-koordinator.marker', { force: true })
  rmSync(fixture, { recursive: true, force: true })
}

console.log('P7-T39 onboarding regression tests passed')
