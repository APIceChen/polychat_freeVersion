// 本地生态用户配置（local-services.json）：覆盖合并 / 回退 / 校验 / 重置，不启动任何服务。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pkg from '../local-services.js';

const { createLocalServices, ollamaStopImages, detectOllamaModelsDir } = pkg;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-svccfg-'));
const handlers = {};
const ipcMain = { handle: (n, f) => { handlers[n] = f; } };
const app = { getPath: () => dir };
let pass = 0, fail = 0;
const check = (name, ok, extra) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : '')); };
const svc = createLocalServices({ app, ipcMain, getToken: () => 'tok', getWorkdir: () => dir });
const cfgPath = svc.configPath;
const byId = (list, id) => list.find((s) => s.id === id);

try {
  check('真 Ollama 停止时连托盘一起结束', ollamaStopImages('C:\\Users\\a\\Programs\\Ollama\\ollama.exe').join(',') === 'ollama app.exe,ollama.exe');
  check('替身进程不误杀本机 Ollama', ollamaStopImages(process.execPath).length === 0);
  const see = (hit) => ({ hasModels: (d) => hit.includes(d), existsDir: (d) => d === 'pointed' || hit.includes(d) });
  check('有清单的 Ollama 目录优先于开发目录', detectOllamaModelsDir(Object.assign({ explicit: [], standard: ['std'], dev: ['dev'] }, see(['std', 'dev']))).source === 'ollama');
  check('只有开发目录有模型时才用它', detectOllamaModelsDir(Object.assign({ standard: ['empty'], dev: ['dev'] }, see(['dev']))).dir === 'dev');
  check('环境变量目录有模型时优先', detectOllamaModelsDir(Object.assign({ explicit: ['pointed'], standard: ['std'], dev: ['dev'] }, see(['pointed', 'std', 'dev']))).source === 'env');
  check('都没有清单时采用已存在的环境变量目录', detectOllamaModelsDir(Object.assign({ explicit: ['pointed'], standard: ['std'], dev: ['dev'] }, see([]))).dir === 'pointed');
  check('发布版没有模型库时不覆盖 Ollama 默认', detectOllamaModelsDir({ standard: ['missing'], dev: [], hasModels: () => false, existsDir: () => false }).source === 'default');
  check('配置路径在 userData', cfgPath === path.join(dir, 'local-services.json'));
  check('新增 IPC 已注册', ['svc-set-config', 'svc-reset-config', 'svc-pick-exe', 'svc-pick-dir', 'svc-open-config', 'svc-help'].every((n) => typeof handlers[n] === 'function'));

  // 损坏配置：回退默认 + 卡片提示，不抛错。
  fs.writeFileSync(cfgPath, '{ bad json', 'utf8');
  let list = await svc.statusAll();
  check('损坏配置回退默认并提示', list.length === 5 && list.every((s) => /无法解析/.test(s.config_error || '')) && byId(list, 'ollama').port === 11434);

  // 选择程序 + 端口覆盖。
  const r1 = await handlers['svc-set-config'](null, { id: 'ollama', exe: process.execPath, port: 19555 });
  check('保存 exe + 端口成功', r1.ok === true && r1.path === cfgPath, JSON.stringify(r1));
  list = await svc.statusAll();
  const ol = byId(list, 'ollama');
  check('exe 覆盖生效', ol.installed === true && ol.path === path.resolve(process.execPath));
  check('端口覆盖到状态与 URL', ol.port === 19555 && ol.url === 'http://127.0.0.1:19555' && /19555/.test(ol.desc));
  check('覆盖项暴露给 UI', ol.overrides.includes('exe') && ol.overrides.includes('port') && ol.config_error === '');
  check('原始覆盖值供配置弹层回填', ol.config.exe === path.resolve(process.execPath) && String(ol.config.port) === '19555');

  const doc = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  check('配置已持久化', doc.version === 1 && doc.services.ollama.exe === path.resolve(process.execPath) && doc.services.ollama.port === 19555);

  // OpenCode 端口覆盖；Hermes 端口不支持；端口范围校验。
  const r2 = await handlers['svc-set-config'](null, { id: 'opencode', port: 19556 });
  check('OpenCode 端口覆盖', r2.ok === true && byId(await svc.statusAll(), 'opencode').port === 19556);
  const badPort = await handlers['svc-set-config'](null, { id: 'ollama', port: 70000 });
  check('非法端口被拒绝', badPort.ok === false && /1–65535/.test(badPort.error));
  const badHermes = await handlers['svc-set-config'](null, { id: 'hermes', port: 9222 });
  check('Hermes 端口覆盖被明确拒绝', badHermes.ok === false && /暂不支持端口/.test(badHermes.error));
  const badModels = await handlers['svc-set-config'](null, { id: 'opencode', modelsDir: dir });
  check('模型目录只允许 Ollama / Strata', badModels.ok === false && /Ollama \/ Strata/.test(badModels.error));
  const badExe = await handlers['svc-set-config'](null, { id: 'ollama', exe: path.join(dir, 'nope.exe') });
  check('不存在的程序被拒绝', badExe.ok === false && /不存在/.test(badExe.error));
  const badId = await handlers['svc-set-config'](null, { id: 'nope', exe: process.execPath });
  check('未知服务被拒绝', badId.ok === false && /未知服务/.test(badId.error));

  // Ollama 模型目录 + 重置。
  const md = path.join(dir, 'models');
  fs.mkdirSync(md, { recursive: true });
  const r3 = await handlers['svc-set-config'](null, { id: 'ollama', modelsDir: md });
  check('Ollama 模型目录可保存', r3.ok === true && JSON.parse(fs.readFileSync(cfgPath, 'utf8')).services.ollama.modelsDir === md);
  const rCtx = await handlers['svc-set-config'](null, { id: 'ollama', context: 16384 });
  const olCtx = byId(await svc.statusAll(), 'ollama');
  check('Ollama 上下文可保存并显示 16K', rCtx.ok === true && String(olCtx.config.context) === '16384' && olCtx.overrides.includes('context') && /16K/.test(olCtx.desc || ''));
  const rr = await handlers['svc-reset-config'](null, 'ollama');
  list = await svc.statusAll();
  const ol2 = byId(list, 'ollama');
  check('重置恢复默认端口且清空覆盖', rr.ok === true && ol2.port === 11434 && ol2.overrides.length === 0 && !ol2.config.context);
  check('其他服务配置不受影响', byId(await svc.statusAll(), 'opencode').port === 19556);

  // Strata（Qwen4）：默认 8080；未配模型目录时不可启动；端口/目录可覆盖。
  const st0 = byId(await svc.statusAll(), 'strata');
  check('Strata 默认端口 8080 且提示配置模型目录', st0 && st0.port === 8080 && /模型目录/.test(st0.preflight_error || '') && st0.url === 'http://127.0.0.1:8080/v1');
  check('Strata 默认上下文 8K', /8K/.test(st0.desc || '') && !st0.config.context);
  const badCtx = await handlers['svc-set-config'](null, { id: 'strata', context: 12345 });
  check('非法上下文被拒绝', badCtx.ok === false && /8K\/16K/.test(badCtx.error));
  const badCtxOther = await handlers['svc-set-config'](null, { id: 'opencode', context: 32768 });
  check('非 Strata 服务拒绝上下文设置', badCtxOther.ok === false && /不支持上下文/.test(badCtxOther.error));
  const badMdDir = await handlers['svc-set-config'](null, { id: 'strata', modelsDir: path.join(dir, 'no-such-md') });
  const stBad = byId(await svc.statusAll(), 'strata');
  check('Strata 不存在的模型目录在 preflight 提示', badMdDir.ok === true && /不存在/.test(stBad.preflight_error || ''), stBad.preflight_error);
  const rStrata = await handlers['svc-set-config'](null, { id: 'strata', port: 19557, modelsDir: md, context: 131072 });
  check('Strata 端口 + 模型目录 + 上下文可保存', rStrata.ok === true, JSON.stringify(rStrata));
  const st1 = byId(await svc.statusAll(), 'strata');
  check('Strata 覆盖生效且 preflight 通过', st1.port === 19557 && !st1.preflight_error && st1.overrides.includes('port') && st1.overrides.includes('modelsDir') && st1.overrides.includes('context'));
  check('Strata 配置回填', st1.config.modelsDir === md && String(st1.config.port) === '19557' && String(st1.config.context) === '131072');
  check('Strata 行显示 128K', /128K/.test(st1.desc || ''), st1.desc);
  const rrStrata = await handlers['svc-reset-config'](null, 'strata');
  const st2 = byId(await svc.statusAll(), 'strata');
  check('Strata 重置恢复默认', rrStrata.ok === true && st2.port === 8080 && st2.overrides.length === 0 && /模型目录/.test(st2.preflight_error || '') && /8K/.test(st2.desc || ''));

  // 默认 Ollama 定义：启动时把上下文注入 OLLAMA_CONTEXT_LENGTH（用假 .cmd 回显环境变量，不拉起真服务）。
  if (process.platform === 'win32') {
    const fake = path.join(dir, 'env-dump.cmd');
    fs.writeFileSync(fake, '@echo off\r\necho CTX=%OLLAMA_CONTEXT_LENGTH% HOST=%OLLAMA_HOST%\r\n');
    const rEnv = await handlers['svc-set-config'](null, { id: 'ollama', exe: fake, port: 19558, context: 32768 });
    const rStart = await svc.start('ollama');
    let envLog = '';
    for (let i = 0; i < 40 && !/CTX=32768/.test(envLog); i++) { await new Promise((r) => setTimeout(r, 150)); envLog = svc.logs('ollama', 50).text || ''; }
    check('Ollama 启动注入 OLLAMA_CONTEXT_LENGTH=32768', rEnv.ok === true && rStart.ok === true && /CTX=32768/.test(envLog) && /HOST=127\.0\.0\.1:19558/.test(envLog), envLog.trim().slice(-160));
    await svc.stop('ollama');
  }
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
