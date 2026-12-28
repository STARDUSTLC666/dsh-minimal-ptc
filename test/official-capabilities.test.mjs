import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import yaml from 'js-yaml'

// Public capability contract checked against dsh-v0.2.2-rc.3's ptc preset.
// Preserve platform expressions as data; service activation is tested below.
const schema = yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: value => value })])
const read = file => yaml.load(readFileSync(new URL(file, import.meta.url), 'utf8'), { schema })
const flatten = rows => rows.flatMap(row => [row, ...(row.group ? flatten(row.config) : [])])
test('现代与兼容预设保留官方定时能力、子代理限制及极简提示词', () => {
  for (const rows of [read('../ptc-minimal.patch.yml')[0].insert[0].config.plugins, read('../presets/ptc-minimal/agent.cordis.yml')]) {
    const all = flatten(rows), persona = all.find(row => row.id === 'persona')
    assert.deepEqual(persona.config, { prefix: 'You are a helpful software engineer assistant.', includeRuntimeContext: false })
    assert.match(persona.name, /(?:^|\/)ptc-persona(?:\.mjs)?$/)
    for (const id of ['tool-fs','tool-fs-search','tool-jobs','tool-schedule','tool-skill','tool-goal','tool-web','tool-todo','tool-ask-user','tool-presentation','present']) assert.ok(all.some(row => row.id === id && row.disabled !== true), id)
    // 0.2.1-rc.2 moved child-model selection to modelSelection/modelDiscovery and
    // removed the separate /list-agents export; 0.2.1-alpha.1 removed backgroundMode.
    const control = all.find(row => row.id === 'tool-subagent-control')
    assert.equal(control.config.interrupt, false)
    const spawn = all.find(row => row.id === 'tool-subagent')
    assert.deepEqual(spawn.config, { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true })
    const fork = all.find(row => row.id === 'tool-subagent-fork')
    assert.deepEqual(fork.config, { provider: 'fork', toolName: 'subagent_fork' })
    assert.equal(all.some(row => row.name === '@deepseek-ai/dsh-tool-subagent-control/list-agents'), false)
    for (const id of ['tool-subagent','tool-subagent-fork']) assert.equal(Object.hasOwn(all.find(row => row.id === id).config, 'backgroundMode'), false)
    // alpha.3 rejects toolFilter during mount. Official scheduling tools already
    // reject delegated callers on alpha.1 too; filtering here is redundant.
    for (const id of ['tool-subagent','tool-subagent-fork']) assert.equal(Object.hasOwn(all.find(row => row.id === id).config, 'toolFilter'), false)
    const schedule = all.find(row => row.id === 'tool-schedule')
    assert.match(schedule.name, /(?:^|\/)schedule-tools(?:\.mjs)?$/)
    assert.equal(schedule.disabled, undefined, 'service readiness cannot disable an entry during parallel startup')
    assert.equal(all.find(row => row.id === 'tool-presentation').config.mode, 'ptc')
    assert.equal(all.some(row => ['agent-instructions','time-context'].includes(row.id)), false)
  }
})

const expressionSchema = yaml.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: expression => ({ expression }) }),
])
function activeRows(rows, tools, platform) {
  const ctx = { get: name => name === 'tools' ? tools : undefined }
  return rows.flatMap(row => {
    const disabled = row.disabled?.expression
      ? new Function('ctx', 'process', 'return (' + row.disabled.expression + ')')(ctx, { platform })
      : row.disabled === true
    if (disabled) return []
    return [row, ...(row.group ? activeRows(row.config, tools, platform) : [])]
  })
}

const ptcImplementations = [
  '@deepseek-ai/dsh-agent-tool-presentation',
  '@deepseek-ai/dsh-tool-executor-ptc',
  '@deepseek-ai/dsh-tool-registry-ptc',
]
const cases = [
  ['legacy', undefined, ptcImplementations[0], true],
  ['0.2.2-rc.3', { setExecutor() {} }, ptcImplementations[1], true],
  ['0.3.0-rc.3', { setRoot() {}, registered() {} }, ptcImplementations[2], true],
  ['0.4.0-rc.1', { setRoot() {}, getRegistration() {} }, ptcImplementations[2], false],
  ['overlapping APIs', { setRoot() {}, setExecutor() {}, getRegistration() {} }, ptcImplementations[2], false],
]

for (const [version, tools, provider, workflows] of cases) {
  test('PTC uses one host provider and compatible delegation tools on ' + version, () => {
    for (const file of ['../ptc-minimal.patch.yml', '../presets/ptc-minimal/agent.cordis.yml']) {
      const doc = yaml.load(readFileSync(new URL(file, import.meta.url), 'utf8'), { schema: expressionSchema })
      const declarative = file.endsWith('.patch.yml')
      const rows = declarative ? doc[0].insert[0].config.plugins : doc
      for (const platform of ['linux', 'win32']) {
        const enabled = activeRows(rows, tools, platform)
        const names = enabled.map(row => row.name)
        assert.deepEqual(names.filter(name => ptcImplementations.includes(name)), [provider])
        const workflow = declarative ? 'workflow-ptc' : 'workflow-worker-thread'
        assert.equal(names.includes('@deepseek-ai/dsh-' + workflow), workflows)
        assert.equal(names.includes('@deepseek-ai/dsh-tool-ralph'), workflows)
        assert.equal(names.includes('@deepseek-ai/dsh-tool-workflow'), false)
        assert.equal(names.includes('@deepseek-ai/dsh-tool-subagent-control/list-agents'), false)
        assert.equal(names.filter(name => name === '@deepseek-ai/dsh-tool-subagent-control').length, 1)
        const children = enabled.filter(row => row.name === '@deepseek-ai/dsh-tool-subagent')
        assert.deepEqual(children.map(row => row.config.provider), ['spawn', 'fork'])
        assert.equal(children.filter(row => row.config.modelDiscovery === true).length, 1)
      }
    }
  })
}
