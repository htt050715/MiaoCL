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
  'net.neoforged.fml.loading.targets.CommonLaunchHandler'
]
let cached: { at: number; commands: string[] } | undefined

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
export async function externalGameUsesDirectory(directory: string): Promise<boolean> {
  if (!cached || Date.now() - cached.at > 800) {
    let stdout: string
    if (process.platform === 'win32') {
      const result = await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process -Filter "Name = \'java.exe\' OR Name = \'javaw.exe\'" | ForEach-Object { $_.CommandLine }'
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }
      )
      stdout = result.stdout
    } else {
      const result = await execute('/bin/ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
      stdout = result.stdout
    }
    cached = { at: Date.now(), commands: stdout.split(/\r?\n/) }
  }
  return cached.commands.some((command) => commandUsesMinecraftGameDirectory(command, directory))
}
