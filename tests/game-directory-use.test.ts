import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { commandUsesMinecraftGameDirectory } from '../src/main/core/gameDirectoryUse'

const gameDirectory = path.join(os.tmpdir(), 'Minecraft instance with spaces')
const assetDirectory = path.join(os.tmpdir(), 'Minecraft assets')

function launchCommand(mainClass: string, gameDir = gameDirectory): string {
  return `java -cp minecraft.jar ${mainClass} --version 1.21.11 --gameDir "${gameDir}" --assetsDir "${assetDirectory}"`
}

test('Gradle JVMs do not count as a running client, even with directory arguments', () => {
  const commands = [
    'org.gradle.launcher.daemon.bootstrap.GradleDaemon',
    'worker.org.gradle.process.internal.worker.GradleWorkerMain',
    'org.gradle.wrapper.GradleWrapperMain'
  ].map((mainClass) => launchCommand(mainClass))
  for (const command of commands) assert.equal(commandUsesMinecraftGameDirectory(command, gameDirectory), false)
})

test('unknown Java tools do not count as Minecraft clients', () => {
  assert.equal(commandUsesMinecraftGameDirectory(launchCommand('com.example.Tool'), gameDirectory), false)
})

test('Minecraft vanilla, Fabric, Forge and NeoForge clients remain protected', () => {
  for (const mainClass of [
    'net.minecraft.client.main.Main',
    'net.fabricmc.loader.impl.launch.knot.KnotClient',
    'net.minecraft.launchwrapper.Launch',
    'cpw.mods.bootstraplauncher.BootstrapLauncher',
    'cpw.mods.modlauncher.Launcher',
    'net.neoforged.fml.startup.Client'
  ]) {
    assert.equal(commandUsesMinecraftGameDirectory(launchCommand(mainClass), gameDirectory), true, mainClass)
  }
})

test('client detection rejects a different directory and incomplete launch arguments', () => {
  const incomplete = `java net.minecraft.client.main.Main --gameDir "${gameDirectory}"`
  const otherDirectory = launchCommand('net.minecraft.client.main.Main', path.join(os.tmpdir(), 'other'))
  assert.equal(commandUsesMinecraftGameDirectory(incomplete, gameDirectory), false)
  assert.equal(commandUsesMinecraftGameDirectory(otherDirectory, gameDirectory), false)
})
