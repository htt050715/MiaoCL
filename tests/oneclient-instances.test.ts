import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { resolveMinecraftRoot } from '../src/main/core/folderPaths'
import { findOneClientInstance, listOneClientInstances, oneClientResourceDirectory } from '../src/main/core/oneClientInstances'
import { writeNbt } from '../src/main/core/nbt'

function fixture(t: { after(fn: () => void): void }) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'miaocl-oneclient-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function cluster(id: string, extra: Record<string, unknown> = {}, group?: string) {
    const dir = path.join(root, 'clusters', id)
    fs.mkdirSync(path.join(dir, 'mods'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.instance.json'), JSON.stringify({ name: '实例 ' + id, mc_version: '1.21.11', mc_loader: 'Fabric', mc_loader_version: '0.20.1', kind: 'one_client', ...extra }))
    if (group !== undefined) fs.writeFileSync(path.join(dir, '.shared_group'), group)
    return dir
  }
  fs.mkdirSync(path.join(root, '.minecraft', 'versions'), { recursive: true })
  return { root, cluster }
}

test('OneClient uses the local and upstream kind spellings and keeps modern mods separate from shared saves', t => {
  const { root, cluster } = fixture(t)
  const dedicated = cluster('独立端')
  fs.writeFileSync(path.join(dedicated, '.dedicated_directory'), '')
  const grouped = cluster('共享组端', { kind: 'oneclient', mc_loader_version: null }, '组 A')
  cluster('旧 Forge', { mc_loader: 'Forge' })
  cluster('原版独立', { kind: 'vanilla', mc_loader: 'minecraft' })
  cluster('坏组', {}, '../another')
  assert.deepEqual(resolveMinecraftRoot(path.join(root, '.minecraft', 'versions')), { path: root, structure: 'oneclient' })
  assert.deepEqual(resolveMinecraftRoot(path.join(root, 'clusters')), { path: root, structure: 'oneclient' })
  assert.equal(listOneClientInstances(root).length, 4)
  const dedicatedInstance = findOneClientInstance(root, '独立端')!
  assert.equal(dedicatedInstance.gameDirectory, dedicated)
  assert.equal(oneClientResourceDirectory(dedicatedInstance, 'resourcepacks'), path.join(root, '.minecraft', 'resourcepacks'))
  assert.equal(oneClientResourceDirectory(listOneClientInstances(root, '原版独立')[0], 'shaderpacks'), path.join(root, 'clusters', '原版独立', 'shaderpacks'))
  const instance = findOneClientInstance(root, '共享组端')!
  assert.equal(instance.externalName, '实例 共享组端')
  assert.equal(instance.gameDirectory, path.join(root, 'shared', '组 A'))
  assert.equal(oneClientResourceDirectory(instance, 'mods'), path.join(grouped, 'mods'))
  assert.throws(() => oneClientResourceDirectory(findOneClientInstance(root, '旧 Forge')!, 'mods'), /启动时切换模组/)
  assert.equal(listOneClientInstances(root, '原版独立')[0].isolated, true)
  assert.deepEqual(listOneClientInstances(root, 'nope'), [])
})

test('OneClient never follows redirected cluster data or shadows a native same-ID entry', t => {
  const { root, cluster } = fixture(t)
  const dedicated = cluster('dedicated', { kind: 'modded' })
  cluster('grouped', {}, 'team')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(path.join(outside, 'team'), { recursive: true })
  fs.symlinkSync(outside, path.join(root, 'shared'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.symlinkSync(outside, path.join(dedicated, 'resourcepacks'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(findOneClientInstance(root, 'grouped'), undefined)
  assert.throws(() => oneClientResourceDirectory(findOneClientInstance(root, 'dedicated')!, 'resourcepacks'), /普通文件夹/)
  fs.mkdirSync(path.join(root, 'versions', 'dedicated'), { recursive: true })
  assert.equal(findOneClientInstance(root, 'dedicated'), undefined)
})

test('OneClient resource mutations, world ZIP roundtrip and busy game protection use the selected cluster only', async t => {
  const { root, cluster } = fixture(t)
  const id = 'fabric-cluster', dir = cluster(id)
  const shared = path.join(root, '.minecraft')
  const nativeRoot = path.join(root, 'miaocl')
  fs.mkdirSync(nativeRoot)
  const settings = { folders: [{ path: nativeRoot, name: 'MiaoCL', isDefault: true }, { path: root, name: 'OneClient', isDefault: false, externalLauncher: 'oneclient' }], activeFolder: root, gameDir: root }
  let running = false
  const handlers = new Map<string, (...args: any[]) => any>()
  const identityFile = path.join(dir, '.instance.json')
  const originalIdentity = fs.readFileSync(identityFile)
  const result = await build({
    stdin: { contents: `export { scanInstalledFolder } from './src/main/core/versions'; export { centerOverview, centerWorlds, backupInstance, restoreWorld, setInstanceJvmArgs } from './src/main/core/instanceCenter'; export { exportTreeZip } from './src/main/core/backupStore'; export { importWorld, probeWorld } from './src/main/core/worlds'; export { setModsEnabled } from './src/main/core/modManagement'; export { resolveResourceDirectory } from './src/main/core/resourceDirectory'; export { importResourceFiles } from './src/main/core/resourceFiles'; export { registerInstanceCenterIpc } from './src/main/core/instanceCenterIpc'; export { checkModUpdates } from './src/main/core/modUpdates'; export { withGameFolder } from './src/main/core/paths'; export { setDefaultGameFolder } from './src/main/core/gameFolders'`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', packages: 'external', format: 'cjs',
    plugins: [{ name: 'runtime-fixture', setup(b) { b.onResolve({ filter: /^\.\/(settings|gameDirectoryUse|modScan|httpClient)$/ }, args => ({ path: args.path.slice(2), external: true })) } }]
  })
  const runtime = createRequire(path.resolve('package.json'))
  const module = { exports: {} as any }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    (name: string) => name === 'electron' ? { app: { getPath: () => root, getName: () => 'test', getVersion: () => 'test' }, nativeImage: {}, ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) } } : name === 'settings' ? { getSettings: () => settings, saveSettings: (patch: object) => Object.assign(settings, patch) } : name === 'gameDirectoryUse' ? { externalGameUsesDirectory: async (directory: string) => running && directory === shared } : name === 'modScan' ? { scanManagedModDirectory: async (directory: string) => { assert.equal(directory, path.join(dir, 'mods')); return [] } } : name === 'httpClient' ? {} : runtime(name), module, module.exports)
  const api = module.exports
  const instance = api.scanInstalledFolder(root, id).versions[0]
  const target = { folder: root, id }
  const mods = path.join(dir, 'mods')
  assert.equal(await api.resolveResourceDirectory(root, id, 'mods'), mods)
  const jar = path.join(root, 'sample.jar')
  fs.writeFileSync(jar, 'fixture')
  assert.equal(api.importResourceFiles([jar], instance, 'mods'), 1)
  assert.equal((await api.setModsEnabled(id, root, ['sample.jar'], false))[0].ok, true)
  assert.equal(fs.readFileSync(path.join(mods, 'sample.jar.disabled'), 'utf8'), 'fixture')
  assert.equal((await api.setModsEnabled(id, root, ['sample.jar.disabled'], true))[0].ok, true)
  assert.equal(fs.existsSync(path.join(shared, 'mods')), false)
  api.registerInstanceCenterIpc(() => null)
  const invoke = (name: string, ...args: any[]) => handlers.get(name)!(null, ...args)
  assert.throws(() => invoke('center:setJvmArgs', target, '-Xmx1G'), /OneClient 管理/)
  await assert.rejects(() => invoke('center:diagnose', target), /OneClient 管理/)
  for (const kind of ['clone', 'repair', 'backup']) {
    await assert.rejects(() => invoke('center:operation', { target, kind }), /OneClient 管理/)
  }
  assert.throws(() => api.setDefaultGameFolder(root), /不可设为默认/)
  assert.deepEqual(await api.withGameFolder(root, () => api.checkModUpdates(id)), { mcVersion: '1.21.11', loader: 'fabric', entries: [] })
  const world = path.join(shared, 'saves', 'one-world')
  fs.mkdirSync(world, { recursive: true })
  fs.writeFileSync(path.join(world, 'level.dat'), writeNbt({ Data: { LevelName: 'OneClient 世界', Version: { Name: '1.21.11' } } }))
  assert.equal((await api.centerOverview(target)).directory, shared)
  assert.equal((await api.centerWorlds(target))[0].name, 'OneClient 世界')
  const record = await api.backupInstance(target, 'before', false, 'one-world')
  await api.restoreWorld(target, record.id, 'restored', false)
  const archive = path.join(root, 'world.zip')
  await api.exportTreeZip(world, archive)
  const candidate = (await api.probeWorld(archive)).candidates[0]
  const options = { targetFolder: root, targetVersionId: id, candidateId: candidate.id, worldName: 'imported' }
  running = true
  await assert.rejects(() => api.setModsEnabled(id, root, ['sample.jar'], false), /正在使用/)
  await assert.rejects(() => api.importWorld(archive, options, () => {}), /正在使用/)
  running = false
  assert.equal((await api.importWorld(archive, options, () => {})).worldDirectory, path.join(shared, 'saves', 'imported'))
  assert.equal(fs.existsSync(path.join(dir, 'saves')), false)
  assert.equal(fs.existsSync(path.join(root, 'versions')), false)
  assert.deepEqual(fs.readFileSync(identityFile), originalIdentity)
})
