import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { commandUsesMinecraftGameDirectory } from '../src/main/core/gameDirectoryUse'

const bundled = build({
  stdin: { contents: "export { restoreRunningGame, getLastLaunch } from './src/main/core/launch'", resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'process-fixture', setup(builder) {
    builder.onResolve({ filter: /^\.\/gameDirectoryUse$/ }, () => ({ path: 'process-fixture', external: true }))
  } }]
}).then(result => result.outputFiles[0].text)

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'miaocl-process-'))
  const file = path.join(root, 'running-game.json')
  const directory = path.join(root, '游戏 with spaces')
  const record = { pid: 123, versionId: 'test', effectiveGameDir: directory, logDir: root, startedAt: new Date().toISOString() }
  const processes = new Map<number, string>()
  let query: (() => void) | undefined
  const runtime = createRequire(path.resolve('package.json'))
  const module = { exports: {} as any }
  new Function('require', 'module', 'exports', await bundled)((name: string) => {
    if (name === 'electron') return { app: { getPath: () => root, getName: () => 'test', getVersion: () => 'test' } }
    if (name === 'process-fixture') return { minecraftProcessUsesDirectory: async (pid: number, dir: string) => {
      query?.()
      return commandUsesMinecraftGameDirectory(processes.get(pid) ?? '', dir)
    } }
    return runtime(name)
  }, module, module.exports)
  const save = (value = record) => fs.writeFileSync(file, JSON.stringify(value))
  save()
  return { api: module.exports, root, file, directory, record, processes, save,
    query: (callback: () => void) => { query = callback },
    command: (main = 'net.minecraft.client.main.Main', dir = directory) => `java ${main} --gameDir "${dir}" --assetsDir "${root}"`,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('restore discards a saved PID reused by Gradle and never reports it as Minecraft', async () => {
  const h = await fixture()
  try {
    h.processes.set(h.record.pid, h.command('org.gradle.launcher.daemon.bootstrap.GradleDaemon'))
    const states: unknown[] = []
    assert.equal(await h.api.restoreRunningGame((state: unknown) => states.push(state)), null)
    assert.deepEqual(states, [])
    assert.equal(fs.existsSync(h.file), false)
    assert.equal(h.processes.size, 1)
  } finally { h.cleanup() }
})

test('restore requires the recorded PID and directory and restores a matching client', async () => {
  const h = await fixture()
  try {
    const states: any[] = []
    h.processes.set(999, h.command())
    assert.equal(await h.api.restoreRunningGame((state: unknown) => states.push(state)), null)
    h.save()
    h.processes.set(h.record.pid, h.command(undefined, path.join(h.root, 'another')))
    assert.equal(await h.api.restoreRunningGame((state: unknown) => states.push(state)), null)
    h.save()
    h.processes.set(h.record.pid, h.command())
    assert.deepEqual(await h.api.restoreRunningGame((state: unknown) => states.push(state)), h.record)
    assert.equal(states.length, 1)
    assert.equal(states[0].status, 'running')
    assert.equal(h.api.getLastLaunch().pid, h.record.pid)
  } finally { h.cleanup() }
})

test('a failed process query retains the saved record for retry without restoring running state', async () => {
  const h = await fixture()
  try {
    const before = fs.readFileSync(h.file, 'utf8')
    h.query(() => { throw new Error('CIM unavailable') })
    assert.equal(await h.api.restoreRunningGame(() => assert.fail('unexpected running state')), null)
    assert.equal(fs.readFileSync(h.file, 'utf8'), before)
    h.query(() => {})
    h.processes.set(h.record.pid, h.command())
    assert.ok(await h.api.restoreRunningGame(() => {}))
  } finally { h.cleanup() }
})

test('an older process query cannot clear or restore a newer launch record', async () => {
  const h = await fixture()
  try {
    const next = { ...h.record, pid: 456 }
    h.query(() => h.save(next))
    assert.equal(await h.api.restoreRunningGame(() => assert.fail('stale state')), null)
    assert.deepEqual(JSON.parse(fs.readFileSync(h.file, 'utf8')), next)
  } finally { h.cleanup() }
})


test('a restored game is cleared when its PID exits or is reused by Gradle', async context => {
  const h = await fixture()
  context.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    h.processes.set(h.record.pid, h.command())
    const states: any[] = []
    await h.api.restoreRunningGame((state: unknown) => states.push(state))
    h.processes.set(h.record.pid, h.command('org.gradle.launcher.daemon.bootstrap.GradleDaemon'))
    context.mock.timers.tick(3000)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(states.map(state => state.status), ['running', 'exited'])
    assert.equal(fs.existsSync(h.file), false)
    assert.ok(h.api.getLastLaunch().endedAt)
    assert.equal(h.processes.size, 1)
  } finally {
    context.mock.timers.reset()
    h.cleanup()
  }
})
