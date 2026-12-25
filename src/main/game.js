'use strict';
const fsp = require('fs/promises');
const path = require('path');
const { launch, DEFAULT_EXTRA_JVM_ARGS } = require('@xmcl/core');
const { splitAddress } = require('./ping');

function supportsQuickPlay(mc) {
  const [major, minor] = mc.split('.').map(Number);
  return major > 1 || minor >= 20;
}

/** Запускает игру. Возвращает процесс и последние строки лога. */
async function startGame({ root, server, versionId, java, gameDir, session, memory, autoJoin }) {
  await fsp.mkdir(gameDir, { recursive: true });
  const options = {
    gamePath: gameDir,
    resourcePath: root,
    javaPath: java,
    version: versionId,
    gameProfile: { name: session.name, id: session.uuid },
    accessToken: session.accessToken,
    launcherName: 'onyx',
    launcherBrand: 'onyx',
    minMemory: Math.min(1024, memory),
    maxMemory: memory,
    extraJVMArgs: [...DEFAULT_EXTRA_JVM_ARGS.filter((a) => !a.startsWith('-Xmx')), ...server.jvmArgs],
    extraExecOption: { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  };
  if (autoJoin && server.address) {
    const { host, port } = splitAddress(server.address);
    if (supportsQuickPlay(server.minecraft)) options.quickPlayMultiplayer = server.address;
    else options.server = { ip: host, port: port || 25565 };
  }
  const child = await launch(options);
  const tail = [];
  const collect = (d) => {
    tail.push(...d.toString('utf8').split(/\r?\n/).filter(Boolean));
    if (tail.length > 200) tail.splice(0, tail.length - 200);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
  return { child, tail };
}

async function writeCrashLog(gameDir, tail, token) {
  const file = path.join(gameDir, 'logs', 'onyx-crash.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const text = tail.join('\n');
  await fsp.writeFile(file, token ? text.split(token).join('***') : text);
  return file;
}

module.exports = { startGame, writeCrashLog, supportsQuickPlay };
