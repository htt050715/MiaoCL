import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { samePath } from './folderPaths'

const execute = promisify(execFile)
const gradleMainClasses = [
  'org.gradle.launcher.daemon.bootstrap.GradleDaemon',
  'org.gradle.process.internal.worker.GradleWorkerMain',
  'worker.org.gradle.process.internal.worker.GradleWorkerMain',
  'org.gradle.wrapper.GradleWrapperMain'
]
const minecraftMainClasses = [
  'net.minecraft.client.main.Main',
  'net.minecraft.launchwrapper.Launch',
  'net.fabricmc.loader.impl.launch.knot.KnotClient',
  'net.fabricmc.loader.launch.knot.KnotClient',
  'org.quiltmc.loader.impl.launch.knot.KnotClient',
  'cpw.mods.bootstraplauncher.BootstrapLauncher',
  'cpw.mods.modlauncher.Launcher',
  'net.neoforged.fml.startup.Client'
]
interface JavaProcess { pid: number; command: string }
let cached: { at: number; processes: JavaProcess[] } | undefined

export function invalidateGameDirectoryUseCache() {
  cached = undefined
}

function commandOption(command: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s|")--${name}(?:=|\\s+)(?:"([^"]+)"|'([^']+)'|(\\S+))`, 'i')
  const match = pattern.exec(command)
  return match?.[1] || match?.[2] || match?.[3]
}

function hasCommandOption(command: string, name: string): boolean {
  return new RegExp(`(?:^|\\s|")--${name}(?:=|[\\s"]|$)`, 'i').test(command)
}

function commandHasMainClass(command: string, mainClass: string): boolean {
  const escaped = mainClass.replaceAll('.', '\\.')
  return new RegExp(`(?:^|[\\s"])${escaped}(?=$|[\\s"])`, 'i').test(command)
}

/** Identify a real Minecraft client before treating its directory as busy. */
export function commandUsesMinecraftGameDirectory(command: string, directory: string): boolean {
  if (gradleMainClasses.some((mainClass) => commandHasMainClass(command, mainClass))) return false
  if (!minecraftMainClasses.some((mainClass) => commandHasMainClass(command, mainClass))) return false
  const gameDirectory = commandOption(command, 'gameDir')
  return !!gameDirectory && hasCommandOption(command, 'assetsDir') && samePath(gameDirectory, directory)
}

/** Keep process arguments in memory only. Never persist account tokens from command lines. */
async function javaProcesses(): Promise<JavaProcess[]> {
  if (cached && Date.now() - cached.at <= 800) return cached.processes
  let processes: JavaProcess[]
  if (process.platform === 'win32') {
    const result = await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
        '$ErrorActionPreference = "Stop"; ' +
        'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "Name = \'java.exe\' OR Name = \'javaw.exe\'" | Select-Object ProcessId, CommandLine)'
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }
    )
    const rows = JSON.parse(result.stdout)
    processes = rows.map((row: { ProcessId: number; CommandLine: string | null }) => ({
      pid: row.ProcessId,
      command: row.CommandLine ?? ''
    }))
  } else {
    const result = await execute('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
    processes = result.stdout.split(/\r?\n/).flatMap(line => {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line)
      return match ? [{ pid: Number(match[1]), command: match[2] }] : []
    })
  }
  cached = { at: Date.now(), processes }
  return processes
}

export async function externalGameUsesDirectory(directory: string): Promise<boolean> {
  return (await javaProcesses()).some(process => commandUsesMinecraftGameDirectory(process.command, directory))
}

/** A saved PID can have been reused by Gradle or another application. */
export async function minecraftProcessUsesDirectory(pid: number, directory: string): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !directory) return false
  const process = (await javaProcesses()).find(process => process.pid === pid)
  return !!process && commandUsesMinecraftGameDirectory(process.command, directory)
}
