import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const cloudDir = resolve(scriptsDir, '..');
const defaultConfigPath = join(cloudDir, 'wrangler.local.jsonc');
const exampleConfigPath = join(cloudDir, 'wrangler.local.example.jsonc');

export function stripJsonc(text) {
  let out = '';
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      if (i < text.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

export function loadLocalConfig(configPath = defaultConfigPath) {
  if (!existsSync(configPath)) {
    throw new Error(
      `找不到本機設定檔：${configPath}\n`
      + `請先複製 ${exampleConfigPath} 為 wrangler.local.jsonc，並修改 name（Worker 名稱）與所需設定。`,
    );
  }
  const raw = readFileSync(configPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(stripJsonc(raw));
  } catch (error) {
    throw new Error(`設定檔 JSONC 語法錯誤（${configPath}）：${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`設定檔內容無效：${configPath}`);
  }
  const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) {
    throw new Error(`Worker name 無效（目前為「${name}」）：請使用小寫英數字與連字號。`);
  }
  const entryRaw = typeof parsed.vars?.CLASSROOM_ENTRY_PREFIX === 'string'
    ? parsed.vars.CLASSROOM_ENTRY_PREFIX.trim()
    : '';
  const entryPrefix = entryRaw
    ? ('/' + entryRaw.replace(/^\/+|\/+$/g, '')).toLowerCase()
    : '/ntputec';
  if (entryRaw && (!/^\/[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(entryPrefix)
    || ['/t', '/s', '/h', '/tec', '/api'].includes(entryPrefix))) {
    throw new Error(`CLASSROOM_ENTRY_PREFIX 無效（目前為「${entryRaw}」）：請使用如 /class 的英文路徑且避開 /t、/s、/h、/tec、/api。`);
  }
  const hasDurableObject = Array.isArray(parsed.durable_objects?.bindings)
    && parsed.durable_objects.bindings.some(item => item?.name === 'CLASSROOM' && item?.class_name === 'ClassroomHub');
  if (!hasDurableObject) {
    throw new Error('設定檔缺少 CLASSROOM (ClassroomHub) Durable Object 綁定，請比對 wrangler.local.example.jsonc。');
  }
  const r2Bucket = Array.isArray(parsed.r2_buckets)
    ? parsed.r2_buckets.find(item => item?.binding === 'CHAT_ATTACHMENTS')?.bucket_name ?? ''
    : '';
  return {
    configPath,
    name,
    entryPrefix,
    brandUnit: parsed.vars?.CLASSROOM_BRAND_UNIT || 'SOIL Meet',
    brandLogo: parsed.vars?.CLASSROOM_BRAND_LOGO || '',
    captionModel: parsed.vars?.GEMINI_CAPTION_MODEL || 'gemini-3.8-flash',
    r2Bucket,
    isPlaceholderName: name === 'my-online-classroom' || name === 'online-classroom',
  };
}

function wranglerScript() {
  const local = join(cloudDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!existsSync(local)) {
    throw new Error('尚未安裝 Wrangler，請先在專案根目錄執行：npm --prefix cloud ci');
  }
  return local;
}

function runCommand(command, args, { capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: cloudDir,
    shell: false,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (capture) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  if (result.status !== 0) {
    throw new Error(`指令執行失敗（exit ${result.status}）：${command} ${args.join(' ')}`);
  }
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function runWrangler(args, options) {
  return runCommand(process.execPath, [wranglerScript(), ...args], options);
}

async function checkEmptyClassroom(baseUrl, entryPrefix) {
  const endpoint = new URL(`${entryPrefix}/fixed-class`, baseUrl).href;
  console.log(`正在檢查正式站是否空堂：${endpoint}`);
  const response = await fetch(endpoint, { headers: { 'Cache-Control': 'no-cache' } });
  if (!response.ok) {
    throw new Error(`無法確認課堂狀態（HTTP ${response.status}）：${endpoint}`);
  }
  const text = (await response.text()).trim();
  if (text !== '{}') {
    throw new Error(`偵測到課堂可能正在進行中（回應：${text.slice(0, 160)}），已中止即時切版以免中斷課堂！`);
  }
  console.log('確認目前為空堂（HTTP 200 {}）。');
}

function parseArgs(argv) {
  const options = {
    mode: 'check',
    config: defaultConfigPath,
    dryRun: false,
    skipTest: false,
    allowPlaceholder: false,
    url: process.env.CLASSROOM_URL || '',
    message: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--mode=')) options.mode = arg.slice(7);
    else if (arg === '--mode' && argv[i + 1]) options.mode = argv[++i];
    else if (arg.startsWith('--config=')) options.config = resolve(cloudDir, arg.slice(9));
    else if (arg === '--config' && argv[i + 1]) options.config = resolve(cloudDir, argv[++i]);
    else if (arg.startsWith('--url=')) options.url = arg.slice(6);
    else if (arg === '--url' && argv[i + 1]) options.url = argv[++i];
    else if (arg.startsWith('--message=')) options.message = arg.slice(10);
    else if (arg === '--message' && argv[i + 1]) options.message = argv[++i];
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--skip-test') options.skipTest = true;
    else if (arg === '--allow-placeholder') options.allowPlaceholder = true;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const summary = loadLocalConfig(options.config);

  console.log('=== 本機雲端教室組態摘要 ===');
  console.log(`- 設定檔：${summary.configPath}`);
  console.log(`- Worker 名稱：${summary.name}`);
  console.log(`- 入口前綴：${summary.entryPrefix}（短網址：/、/t、/h）`);
  console.log(`- 單位抬頭：${summary.brandUnit}`);
  console.log(`- 標誌網址：${summary.brandLogo || '（未設定，使用預設圖示）'}`);
  console.log(`- 聊天室附件 R2：${summary.r2Bucket || '（未啟用，可日後再補）'}`);
  console.log(`- 字幕模型：${summary.captionModel}`);

  if (summary.isPlaceholderName && !options.allowPlaceholder && options.mode !== 'check') {
    throw new Error('請先將 wrangler.local.jsonc 的 "name" 從預設範例名稱改成您自己專屬的 Worker 名稱。');
  }

  if (options.mode === 'check') {
    if (summary.isPlaceholderName) {
      console.log('提示：目前 name 仍為範例名稱，正式部署前請改成專屬 Worker 名稱。');
    }
    console.log('組態檢查通過。');
    return;
  }

  wranglerScript();
  console.log('\n[1/3] 同步共用前端資源...');
  runCommand(process.execPath, [join(scriptsDir, 'sync-public.mjs')]);

  if (!options.skipTest) {
    console.log('\n[2/3] 執行雲端版自動化測試...');
    runCommand(process.execPath, ['--test', join(cloudDir, 'test', 'classroom-hub.test.mjs')]);
  }

  if (options.mode === 'init') {
    console.log('\n[3/3] 執行首次部署（wrangler deploy）...');
    const deployArgs = ['deploy', '--config', summary.configPath];
    if (options.dryRun) deployArgs.push('--dry-run');
    runWrangler(deployArgs);
    if (!options.dryRun) {
      console.log('\n首次部署完成！接下來請依需求設定機密環境變數（未設定過才需執行）：');
      console.log(`  npx wrangler secret put MEETING_FIXED_TEACHER_CODE --config "${summary.configPath}"`);
      console.log(`  npx wrangler secret put CF_REALTIME_APP_ID         --config "${summary.configPath}"`);
      console.log(`  npx wrangler secret put CF_REALTIME_APP_SECRET     --config "${summary.configPath}"`);
      console.log(`  （選配 TURN）npx wrangler secret put CF_TURN_KEY_ID / CF_TURN_API_TOKEN --config "${summary.configPath}"`);
      console.log(`  （選配多語字幕）npx wrangler secret put GEMINI_API_KEY --config "${summary.configPath}"`);
    }
    return;
  }

  if (options.mode === 'upgrade') {
    if (options.url) {
      await checkEmptyClassroom(options.url, summary.entryPrefix);
    } else {
      console.log('\n提示：未指定 --url，略過線上空堂自動檢查；請先確認目前沒有課堂進行中。');
    }

    console.log('\n[3/3] 上傳候選版本並保留既有變數與機密...');
    const uploadArgs = [
      'versions', 'upload',
      '--name', summary.name,
      '--config', summary.configPath,
      '--keep-vars',
    ];
    if (options.message) uploadArgs.push('--message', options.message);
    if (options.dryRun) {
      uploadArgs.push('--dry-run');
      runWrangler(uploadArgs);
      console.log('\n升級預演完成（未變動正式流量）。');
      return;
    }

    const uploadOutput = runWrangler(uploadArgs, { capture: true });
    const match = uploadOutput.match(/Worker Version ID:\s*([0-9a-f-]{36})/i);
    if (!match) {
      throw new Error('上傳成功但未解析到 Worker Version ID，請手動執行 wrangler versions deploy。');
    }
    const versionId = match[1];
    console.log(`\n正在即時切版至 ${versionId}（100% 流量）...`);
    const deployVersionArgs = [
      'versions', 'deploy', `${versionId}@100%`,
      '--name', summary.name,
      '--config', summary.configPath,
      '--durable-objects-code-update-mode', 'immediate',
      '--yes',
    ];
    if (options.message) deployVersionArgs.push('--message', options.message);
    runWrangler(deployVersionArgs);
    console.log(`\n升級完成！目前線上版本：${versionId}`);
    return;
  }

  throw new Error(`不支援的模式：${options.mode}（可用：check、init、upgrade）。`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`\n[deploy-local 失敗] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
