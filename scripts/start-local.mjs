import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const checkOnly = process.argv[2] === '--check';
const go = process.env.GO_BIN || 'go';
const teacherCode = process.env.MEETING_FIXED_TEACHER_CODE;

function port(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error(name + ' 必須是 1024 至 65535 的整數。');
  }
  return value;
}

function launch(command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
  const finished = new Promise(resolve => {
    child.once('error', error => resolve(error.message));
    child.once('exit', (code, signal) => resolve(signal || String(code)));
  });
  return { child, finished };
}

async function waitForService(service, url, label, headers, isReady = () => true) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (service.child.exitCode !== null || service.child.signalCode ||
        service.child.killed || !service.child.pid) break;
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(800) });
      const healthy = response.ok && await isReady(response);
      if (!response.bodyUsed) await response.body?.cancel();
      if (healthy) return;
    } catch {
      // The service may still be starting.
    }
    await sleep(250);
  }
  throw new Error(label + '未能啟動。請查看前面的程序輸出，並確認連接埠未被占用。');
}

async function run() {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const goVersion = spawnSync(go, ['version'], { encoding: 'utf8', timeout: 10_000 });
  const version = goVersion.stdout?.match(/\bgo(\d+)\.(\d+)/);
  const problems = [];
  if (nodeMajor < 24) problems.push('請安裝 Node.js 24 或更新的 LTS 版。https://nodejs.org/en/download');
  if (!version || goVersion.status !== 0 || (Number(version[1]) === 1 && Number(version[2]) < 26)) {
    problems.push('找不到可用的 Go 1.26 或以上版本。安裝後重開終端機，或用 GO_BIN 指定 go 執行檔。https://go.dev/doc/install');
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log('Node.js ' + process.version + '｜' + goVersion.stdout.trim());
  if (checkOnly) {
    console.log(teacherCode ? '已有本機教師密碼。' : '尚未設定本機教師密碼，請依 README 設定 MEETING_FIXED_TEACHER_CODE。');
    return;
  }
  if (!teacherCode?.trim()) throw new Error('請先依 README 設定 MEETING_FIXED_TEACHER_CODE。');

  const http = port('CLASSROOM_PORT', 8794);
  const mediaHttp = port('CLASSROOM_SFU_HTTP_PORT', 8795);
  const mediaUdp = port('CLASSROOM_SFU_UDP_PORT', 8446);
  if (http === mediaHttp) throw new Error('教室 HTTP 與 SFU HTTP 連接埠必須不同。');

  const toolDirectory = join(root, '.dev-tools');
  await mkdir(toolDirectory, { recursive: true });
  const executable = join(toolDirectory, process.platform === 'win32' ? 'meeting-sfu.exe' : 'meeting-sfu');
  console.log('正在建置 Go 影音服務…');
  const build = spawnSync(go, ['build', '-o', executable, '.'], { cwd: join(root, 'sfu'), stdio: 'inherit' });
  if (build.error || build.status !== 0) {
    throw new Error('Go 建置失敗。請檢查上方錯誤、模組下載與 README 的缺件說明。');
  }

  const key = randomBytes(32).toString('hex');
  const sfUrl = 'http://127.0.0.1:' + mediaHttp;
  // Keep this runner local even if the terminal previously loaded public settings.
  const env = {
    ...process.env,
    MEETING_HOST: '127.0.0.1',
    MEETING_PORT: String(http),
    MEETING_SFU_KEY: key,
    MEETING_SFU_URL: sfUrl,
    MEETING_SFU_HTTP: '127.0.0.1:' + mediaHttp,
    MEETING_SFU_UDP: '127.0.0.1:' + mediaUdp,
    MEETING_SFU_PUBLIC_IP: '',
    MEETING_PUBLIC_ORIGIN: '',
    MEETING_TEST_KEY: '',
    MEETING_STUN_URL: '',
    MEETING_TURN_URL: '',
    MEETING_TURN_SECRET: '',
    MEETING_ICE_POLICY: 'all',
    TLS_CERT: '',
    TLS_KEY: '',
  };
  const base = 'http://127.0.0.1:' + http;
  const children = [];
  let stopping = false;
  function stop() {
    stopping = true;
    for (const { child } of children) if (child.exitCode === null) child.kill();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const sfu = launch(executable, [], env);
    children.push(sfu);
    await waitForService(sfu, sfUrl + '/activity', '影音服務', { Authorization: 'Bearer ' + key });
    const app = launch(process.execPath, ['server.mjs'], env);
    children.push(app);
    await waitForService(app, base + '/capabilities', '教室服務', undefined, async response => (await response.json()).classroom);
    console.log('教師入口 ' + base + '/ntputec/teacher');
    console.log('學生入口 ' + base + '/ntputec');
    const outcome = await Promise.race(children.map(child => child.finished));
    if (!stopping) throw new Error('教室程序意外結束，代碼 ' + outcome + '。');
  } catch (error) {
    if (!stopping) throw error;
  } finally {
    stop();
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
