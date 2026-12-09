#!/usr/bin/env node
// 记忆 embedding 模型对比（可选，需本机 Ollama 或 OpenAI 兼容 /v1）
// 用法：
//   node test/embed-bench.mjs
//   node test/embed-bench.mjs --base http://127.0.0.1:11434/v1 --models nomic-embed-text,bge-m3
// 只调用本地端点，不向网页站点发送任何内容；未安装的模型会被跳过。
const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const base = String(getArg('base', process.env.MEM_EMBED_BASE || 'http://127.0.0.1:11434/v1')).replace(/\/+$/, '');
const models = String(getArg('models', 'nomic-embed-text,bge-m3,bge-zh')).split(',').map((s) => s.trim()).filter(Boolean);
const texts = [
  '项目约定：所有回复先给结论，再给理由。',
  'Harness 的工作区根目录是创意开发，写入必须批准。',
  '我偏好中文回答，代码保留英文标识符。',
  '向量检索失败时回退关键词，不阻塞发送。',
  '记忆库只保存在本机，不上传云端。'
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function embed(model) {
  const t0 = performance.now();
  const res = await fetch(base + '/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: texts })
  });
  const ms = Math.round(performance.now() - t0);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json.error && json.error.message) || ('HTTP ' + res.status));
  const data = json.data || json.embeddings || [];
  const vec = data[0] && (Array.isArray(data[0]) ? data[0] : data[0].embedding);
  if (!Array.isArray(vec)) throw new Error('返回中没有 embedding 数组');
  return { ms, dim: vec.length, count: data.length };
}

console.log('embedding endpoint:', base);
console.log('models:', models.join(', '));
const rows = [];
for (const model of models) {
  try {
    const r = await embed(model);
    rows.push({ model, ok: true, ...r });
    console.log('PASS | ' + model + ' | dim=' + r.dim + ' | ' + r.ms + 'ms / ' + texts.length + ' 条');
  } catch (e) {
    rows.push({ model, ok: false, error: e.message });
    console.log('SKIP | ' + model + ' | ' + e.message);
  }
  await sleep(300);
}
const ok = rows.filter((r) => r.ok);
if (ok.length > 1) {
  const best = ok.slice().sort((a, b) => a.ms - b.ms)[0];
  console.log('建议：' + best.model + ' 在本机本次对比中最快（' + best.ms + 'ms）；中文召回质量仍需用真实记忆样本评估。');
}
if (!ok.length) {
  console.log('提示：先 ollama pull nomic-embed-text，或确认 Ollama 已在 11434 运行。');
  process.exitCode = 1;
}