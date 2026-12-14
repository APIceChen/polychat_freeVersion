// client-token-sync 单元自检：只同步 OpenCode/Hermes 中属于 PolyChat 的字段，保留其它 provider。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pkg from '../client-token-sync.js';

const { state, sync } = pkg;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-token-'));
const TOK = 'new-token-123';
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

try {
  const oc = path.join(dir, 'opencode.json');
  fs.writeFileSync(oc, JSON.stringify({
    provider: {
      polychat: { options: { baseURL: 'http://127.0.0.1:17322/v1', apiKey: 'old' } },
      ollama: { options: { baseURL: 'http://127.0.0.1:11434/v1', apiKey: 'ollama' } }
    },
    mcp: { polychat: { url: 'http://127.0.0.1:17322/mcp', headers: { Authorization: 'Bearer old' } } }
  }, null, 2), 'utf8');
  check('OpenCode 旧令牌识别为 stale', state('opencode', oc, TOK) === 'stale');
  const r1 = sync('opencode', oc, TOK);
  const j1 = JSON.parse(fs.readFileSync(oc, 'utf8'));
  check('OpenCode 同步成功且写回两处', r1.ok && j1.provider.polychat.options.apiKey === TOK && j1.mcp.polychat.headers.Authorization === 'Bearer ' + TOK);
  check('OpenCode 其它 provider 不受影响', j1.provider.ollama.options.apiKey === 'ollama');
  check('OpenCode 同步后 state=ok', state('opencode', oc, TOK) === 'ok');
  check('OpenCode 已备份', !!r1.backup && fs.existsSync(r1.backup));

  const hm = path.join(dir, 'config.yaml');
  fs.writeFileSync(hm, [
    'model:',
    '  provider: custom',
    '  base_url: http://127.0.0.1:17322/v1',
    '  key_env: POLYCHAT_TOKEN',
    '  api_key: old',
    'mcp_servers:',
    '  polychat:',
    '    url: http://127.0.0.1:17322/mcp',
    '    headers:',
    '      Authorization: Bearer old',
    'fallback_providers:',
    '- provider: custom',
    '  model: qwen3:8b',
    '  api_key: local',
    ''
  ].join('\n'), 'utf8');
  check('Hermes 旧令牌识别为 stale', state('hermes', hm, TOK) === 'stale');
  const r2 = sync('hermes', hm, TOK);
  const y2 = fs.readFileSync(hm, 'utf8');
  check('Hermes 同步 model.api_key 与 MCP Authorization', r2.ok && /^\s*api_key: new-token-123$/m.test(y2) && /Authorization: Bearer new-token-123/.test(y2));
  check('Hermes fallback provider 的 local key 保留', /model: qwen3:8b\n\s+api_key: local/.test(y2));
  check('Hermes 同步后 state=ok', state('hermes', hm, TOK) === 'ok');
  check('Hermes 已备份', !!r2.backup && fs.existsSync(r2.backup));
  check('重复同步返回 already', sync('hermes', hm, TOK).already === true);

  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, '{not json', 'utf8');
  check('非法 JSON → unknown', state('opencode', bad, TOK) === 'unknown');
  check('非法 JSON 同步报错', sync('opencode', bad, TOK).ok === false);
  check('缺失文件 → missing', state('hermes', path.join(dir, 'none.yaml'), TOK) === 'missing');
} catch (e) {
  fail++;
  console.log('FAIL | 套件异常 | ' + (e && e.message));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
