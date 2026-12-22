import fs from 'node:fs'
import path from 'node:path'
import type { InstalledVersion } from '../../shared/types'

function safeName(name: string): boolean {
  return !!name && name === name.trim() && !/[\\/:*?"<>|\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

/** Check every existing component; OneClient also creates runtime links inside the shared root. */
export function oneClientDirectory(root: string, directory: string): string {
  const relative = path.relative(root, directory)
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw new Error('OneClient 目录超出数据根')
  if (!fs.lstatSync(root).isDirectory()) throw new Error('OneClient 数据根不是普通文件夹')
  let current = root
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw new Error('OneClient 目录不是普通文件夹：' + current)
    if (!stat) break
  }
  return directory
}

function readFile(directory: string, name: string, limit: number): string | undefined {
  const file = path.join(directory, name)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.size > limit) throw new Error('无效的 OneClient 文件：' + name)
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
}

export function isOneClientDataRoot(folder: string): boolean {
  try {
    return fs.lstatSync(path.join(folder, 'clusters')).isDirectory()
  } catch { return false }
}

export function findOneClientInstance(folder: string, id: string): InstalledVersion | undefined {
  if (!safeName(id) || !isOneClientDataRoot(folder)) return
  try {
    const root = fs.realpathSync.native(folder)
    // Native and external instances share the same folder/id key. Never route a native entry to a cluster.
    if (fs.lstatSync(path.join(root, 'versions', id), { throwIfNoEntry: false })) return
    const cluster = oneClientDirectory(root, path.join(root, 'clusters', id))
    const raw = readFile(cluster, '.instance.json', 64 * 1024)
    if (!raw) return
    const identity = JSON.parse(raw)
    const { name, mc_version: mcVersion, mc_loader, mc_loader_version, kind = 'oneclient' } = identity
    if (typeof name !== 'string' || !name.trim() || typeof mcVersion !== 'string' || !mcVersion.trim() || typeof mc_loader !== 'string' || !['oneclient', 'one_client', 'vanilla', 'modded'].includes(kind)) return
    const ownPacks = kind === 'vanilla' || kind === 'modded'
    const isolated = ownPacks || !!fs.lstatSync(path.join(cluster, '.dedicated_directory'), { throwIfNoEntry: false })
    const group = ownPacks ? undefined : readFile(cluster, '.shared_group', 4096)?.trim()
    if (group && !safeName(group)) return
    const sharedDirectory = group ? path.join(root, 'shared', group) : path.join(root, '.minecraft')
    const gameDirectory = oneClientDirectory(root, isolated ? cluster : sharedDirectory)
    const loaderName = mc_loader.toLowerCase()
    const loaderVersion = typeof mc_loader_version === 'string' && mc_loader_version.trim() ? mc_loader_version.trim() : undefined
    const [major, minor = 0] = (loaderVersion ?? '999.0.0').split(/[+-]/, 1)[0].split('.').map(Number)
    const clusterMods = ['fabric', 'ornithe'].includes(loaderName) && (major > 0 || major === 0 && minor >= 15)
    // Shared instances with older loaders swap mods at launch; their shared folder cannot be edited safely by instance.
    const modsDirectory = isolated || clusterMods ? path.join(cluster, 'mods') : undefined
    const loader = loaderName === 'ornithe' ? 'fabric' : ['fabric', 'forge', 'neoforge', 'quilt'].includes(loaderName) ? loaderName as InstalledVersion['loader'] : undefined
    return { id, externalName: name, sharedPacksDirectory: ownPacks ? undefined : sharedDirectory, folder: root, externalLauncher: 'oneclient', externalLoaderName: mc_loader, mcVersion, loader, loaderVersion, isolated, gameDirectory, modsDirectory, isolationReason: isolated ? 'explicit' : 'shared' }
  } catch {
    // Unknown or unsafe layout is excluded rather than falling back to a different instance's data.
    return undefined
  }
}

export function listOneClientInstances(folder: string, onlyId?: string): InstalledVersion[] {
  if (!isOneClientDataRoot(folder)) return []
  if (onlyId) {
    const instance = findOneClientInstance(folder, onlyId)
    return instance ? [instance] : []
  }
  try {
    return fs.readdirSync(path.join(folder, 'clusters'), { withFileTypes: true }).flatMap(entry => {
      const instance = entry.isDirectory() ? findOneClientInstance(folder, entry.name) : undefined
      return instance ? [instance] : []
    })
  } catch { return [] }
}

export function oneClientResourceDirectory(instance: InstalledVersion, kind: string): string {
  if (!['mods', 'resourcepacks', 'shaderpacks'].includes(kind) || !instance.gameDirectory) throw new Error('无效资源目录')
  if (kind === 'mods' && !instance.modsDirectory) throw new Error('此 OneClient 共享实例会在启动时切换模组，请在 OneClient 内管理模组')
  return oneClientDirectory(instance.folder, kind === 'mods' ? instance.modsDirectory! : path.join(instance.sharedPacksDirectory ?? instance.gameDirectory, kind))
}
