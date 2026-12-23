// 生成 512 客户 GLM 模拟复盘 HTML 报告（单文件、内联数据、可搜索筛选分页）
import fs from 'node:fs';
import path from 'node:path';

const inFile = process.argv[2] || 'logs/sim-results-512.json';
const outFile = process.argv[3] || 'logs/sim-report-512.html';
const raw = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const results = (raw.results || []).filter(Boolean);
const all = raw.results || [];
for (const r of results) if (r.source === 'prod') r.source = 'real';

const checkCounts = {};
const checkSamples = {};
for (const r of results) {
  for (const c of r.checks || []) {
    const code = String(c).split(':')[0];
    checkCounts[code] = (checkCounts[code] || 0) + 1;
    if (!checkSamples[code]) checkSamples[code] = [];
    if (checkSamples[code].length < 6) checkSamples[code].push(r.id);
  }
}
const bySource = {};
const byType = {};
const byLang = {};
const byCountry = {};
let totalTurns = 0, totalBubbles = 0, missingZh = 0, noReply = 0, failed = 0, doneCount = 0;
for (const r of results) {
  bySource[r.source || 'unknown'] = (bySource[r.source || 'unknown'] || 0) + 1;
  byType[r.type || 'unknown'] = (byType[r.type || 'unknown'] || 0) + 1;
  byLang[r.lang || 'unknown'] = (byLang[r.lang || 'unknown'] || 0) + 1;
  byCountry[r.country || 'unknown'] = (byCountry[r.country || 'unknown'] || 0) + 1;
  totalTurns += (r.turns || []).length;
  totalBubbles += (r.turns || []).reduce((a, t) => a + (t.bubbles || []).length, 0);
  missingZh += Number(r.missingZh || 0);
  noReply += Number(r.noReply || 0);
  if (r.fatal) failed++;
  if (r.done) doneCount++;
}
const cleanScenarios = results.filter((r) => !(r.checks || []).length).length;
const withChecks = results.length - cleanScenarios;
const stats = {
  total: all.length, completed: Number(raw.completed || doneCount), doneCount, results: results.length,
  cleanScenarios, withChecks, failed, totalTurns, totalBubbles, missingZh, noReply,
  bySource, byType, byLang, byCountry, checkCounts, checkSamples,
  model: raw.model || '', kbMeta: raw.kbMeta || {}, runAt: raw.runAt || '',
};
const payload = { stats, results };
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const checkRows = Object.entries(checkCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td>${v}</td><td class="muted">${esc((checkSamples[k] || []).join(', '))}</td></tr>`).join('');
const typeRows = Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="bar-row"><span class="bar-label">${esc(k)}</span><span class="bar-track"><span class="bar-fill" style="width:${Math.max(2, Math.round(v / Math.max(1, results.length) * 100))}%"></span></span><span class="bar-val">${v}</span></div>`).join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WSAI 512 客户 GLM 模拟对话复盘报告</title>
<style>
:root{--bg:#0b0d18;--panel:#131627;--panel2:#181c31;--line:#282d49;--txt:#e8ebff;--muted:#9aa1c4;--accent:#8f8cff;--accent2:#55d6c2;--warn:#ffb86b;--danger:#ff7a90;--ok:#59d99a}
*{box-sizing:border-box}
html,body{margin:0;background:radial-gradient(1200px 600px at 15% -10%,#27225c 0,transparent 55%),var(--bg);color:var(--txt);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6}
a{color:var(--accent2)}
.wrap{max-width:1280px;margin:0 auto;padding:28px 18px 80px}
.hero{padding:26px 26px 22px;border:1px solid var(--line);border-radius:22px;background:linear-gradient(135deg,rgba(104,96,255,.18),rgba(25,29,55,.88) 55%,rgba(38,24,74,.8));box-shadow:0 16px 50px rgba(0,0,0,.35)}
.hero h1{margin:0 0 6px;font-size:26px;letter-spacing:.2px}
.hero p{margin:0;color:var(--muted)}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--line);border-radius:999px;background:rgba(255,255,255,.03);font-size:12px;color:var(--muted)}
.pill b{color:var(--txt);font-weight:600}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:18px 0}
.stat{padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--panel)}
.stat .k{font-size:12px;color:var(--muted)}
.stat .v{font-size:24px;font-weight:700;margin-top:2px}
.stat .v.ok{color:var(--ok)}.stat .v.warn{color:var(--warn)}.stat .v.danger{color:var(--danger)}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
@media(max-width:860px){.grid2{grid-template-columns:1fr}}
.card{padding:16px 18px;border:1px solid var(--line);border-radius:16px;background:var(--panel)}
.card h2{margin:0 0 10px;font-size:15px}
table{width:100%;border-collapse:collapse;font-size:12px}
td,th{padding:7px 8px;border-bottom:1px solid rgba(255,255,255,.06);text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:500}
code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:#c8c4ff;background:rgba(143,140,255,.12);padding:1px 5px;border-radius:5px}
.muted{color:var(--muted)}
.bar-row{display:grid;grid-template-columns:190px 1fr 40px;gap:8px;align-items:center;margin:5px 0;font-size:12px}
.bar-label{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{height:8px;border-radius:99px;background:rgba(255,255,255,.06);overflow:hidden}
.bar-fill{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#6d63ff,#45d4c4)}
.bar-val{text-align:right;color:var(--muted)}
.filters{position:sticky;top:0;z-index:5;margin:18px 0 12px;padding:12px;border:1px solid var(--line);border-radius:16px;background:rgba(15,18,34,.92);backdrop-filter:blur(10px);display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input,select{background:#0e1122;color:var(--txt);border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:13px;outline:none}
input:focus,select:focus{border-color:var(--accent)}
input[type=search]{flex:1;min-width:180px}
.btn{border:1px solid var(--line);background:rgba(143,140,255,.12);color:var(--txt);border-radius:10px;padding:8px 12px;cursor:pointer;font-size:13px}
.btn:hover{background:rgba(143,140,255,.22)}
.count{width:100%;color:var(--muted);font-size:12px;margin:0 0 10px}
.scenario{border:1px solid var(--line);border-radius:18px;background:var(--panel);margin:0 0 14px;overflow:hidden}
.sc-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(255,255,255,0));border-bottom:1px solid var(--line)}
.sc-id{font-weight:700;color:#fff}
.tag{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);background:rgba(255,255,255,.03)}
.tag.real{border-color:rgba(89,217,154,.35);color:#8ce8bb;background:rgba(89,217,154,.08)}
.tag.chk{border-color:rgba(255,122,144,.45);color:#ffb3c0;background:rgba(255,122,144,.08)}
.tag.clean{border-color:rgba(89,217,154,.35);color:#8ce8bb;background:rgba(89,217,154,.07)}
.sc-focus{padding:8px 16px 0;color:var(--muted);font-size:12px}
.turns{padding:10px 16px 16px}
.turn{margin-top:12px}
.speaker{font-size:11px;color:var(--muted);margin:0 0 4px}
.msg{max-width:92%;padding:10px 12px;border-radius:14px;border:1px solid var(--line);white-space:pre-wrap;word-break:break-word}
.msg.cust{background:#11152a}
.msg.ai{background:linear-gradient(135deg,rgba(104,96,255,.16),rgba(25,29,55,.6));margin-left:auto}
.msg .zh{display:block;margin-top:6px;padding-top:6px;border-top:1px dashed rgba(255,255,255,.1);color:#bfc5e7;font-size:12.5px}
.msg .none{color:var(--warn);font-size:11px}
.cards{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;justify-content:flex-end}
.pcard{font-size:11px;border:1px solid var(--line);border-radius:8px;padding:4px 8px;color:var(--muted);background:#101427;max-width:100%;overflow-wrap:anywhere}
.chkline{padding:8px 16px 12px;border-top:1px solid var(--line);color:#ffb3c0;font-size:12px}
.pager{display:flex;gap:8px;align-items:center;justify-content:center;margin:18px 0}
.pager button:disabled{opacity:.4;cursor:default}
.empty{padding:40px;text-align:center;color:var(--muted)}
footer{margin-top:26px;color:var(--muted);font-size:12px;text-align:center}
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <h1>WSAI 512 客户 GLM 模拟对话复盘报告</h1>
    <p>使用最终融合知识库 · 系统真实接待链路 · 模型 ${esc(stats.model || '-')} · 客户问题与 AI 回复均附中文翻译</p>
    <div class="meta">
      <span class="pill">生成时间 <b>${esc(stats.runAt || '-')}</b></span>
      <span class="pill">知识库 <b>${esc(stats.kbMeta.playbookVersion || '-')}</b></span>
      <span class="pill">通用复盘规则 <b>${esc(stats.kbMeta.generalReviewRules ?? '-')}</b></span>
      <span class="pill">行业复盘规则 <b>${esc(stats.kbMeta.industryReviewRules ?? '-')}</b></span>
      <span class="pill">模拟分布 <b>真实归档 ${bySource.prod || bySource.real || 0} · 构造 ${bySource.synthetic || 0}</b></span>
    </div>
  </div>
  <div class="stats">
    <div class="stat"><div class="k">模拟客户总数</div><div class="v">${all.length}</div></div>
    <div class="stat"><div class="k">已完成对话</div><div class="v ok">${stats.doneCount}</div></div>
    <div class="stat"><div class="k">总轮次 / 回复条数</div><div class="v">${totalTurns} / ${totalBubbles}</div></div>
    <div class="stat"><div class="k">无审计告警场景</div><div class="v ok">${cleanScenarios}</div></div>
    <div class="stat"><div class="k">有审计告警场景</div><div class="v ${withChecks ? 'warn' : 'ok'}">${withChecks}</div></div>
    <div class="stat"><div class="k">缺失中文译文条数</div><div class="v ${missingZh ? 'warn' : 'ok'}">${missingZh}</div></div>
    <div class="stat"><div class="k">无回复轮次 / 致命错误</div><div class="v ${noReply + failed ? 'danger' : 'ok'}">${noReply} / ${failed}</div></div>
  </div>
  <div class="grid2">
    <div class="card">
      <h2>审计告警统计</h2>
      ${checkRows ? `<table><thead><tr><th>检查项</th><th>次数</th><th>示例场景</th></tr></thead><tbody>${checkRows}</tbody></table>` : '<p class="muted">全部场景通过确定性审计，无告警。</p>'}
    </div>
    <div class="card">
      <h2>情境类型分布</h2>
      ${typeRows || '<p class="muted">暂无数据</p>'}
      <h2 style="margin-top:16px">语言分布</h2>
      ${Object.entries(byLang).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<span class="tag" style="margin:3px 4px 0 0">${esc(k)} · ${v}</span>`).join('')}
    </div>
  </div>

  <div class="filters">
    <input id="q" type="search" placeholder="搜索客户名/国家/客户原话/中文翻译/AI回复/审计项…">
    <select id="source"><option value="">全部来源</option><option value="real">真实归档客户</option><option value="synthetic">构造情境客户</option></select>
    <select id="type"><option value="">全部情境</option>${Object.keys(byType).sort().map(k=>`<option value="${esc(k)}">${esc(k)} (${byType[k]})</option>`).join('')}</select>
    <select id="lang"><option value="">全部语言</option>${Object.keys(byLang).sort().map(k=>`<option value="${esc(k)}">${esc(k)} (${byLang[k]})</option>`).join('')}</select>
    <select id="chk"><option value="">全部审计状态</option><option value="with">有告警</option><option value="clean">无告警</option><option value="missingzh">缺中文译文</option></select>
    <button class="btn" id="reset">重置</button>
  </div>
  <div class="count" id="count"></div>
  <div id="list"></div>
  <div class="pager">
    <button class="btn" id="prev">上一页</button>
    <span id="pageInfo" class="muted"></span>
    <button class="btn" id="next">下一页</button>
  </div>
  <footer>WSAI · 512 客户模拟复盘报告 · 所有对话均由系统真实接待调用链生成并保存 · 中文翻译来自系统出站译文</footer>
</div>
<script>
const DATA = ${JSON.stringify(payload).replace(/</g, '\\u003c')};
const PAGE_SIZE = 12;
let state = { q: '', source: '', type: '', lang: '', chk: '', page: 1 };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function filtered(){
  const q = state.q.trim().toLowerCase();
  return DATA.results.filter(r => {
    if(state.source && (r.source || '') !== state.source) return false;
    if(state.type && (r.type || '') !== state.type) return false;
    if(state.lang && (r.lang || '') !== state.lang) return false;
    if(state.chk === 'with' && !(r.checks || []).length) return false;
    if(state.chk === 'clean' && (r.checks || []).length) return false;
    if(state.chk === 'missingzh' && !Number(r.missingZh || 0)) return false;
    if(!q) return true;
    const hay = [r.id, r.name, r.title, r.country, r.lang, r.type, r.focus, r.archiveCode, (r.checks||[]).join(' '),
      ...(r.turns||[]).flatMap(t => [t.customer, t.customerZh, ...(t.bubbles||[]).flatMap(b => [b.t, b.zh])])].join(' ').toLowerCase();
    return hay.includes(q);
  });
}
function render(){
  const rows = filtered();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  if(state.page > pages) state.page = pages;
  const start = (state.page - 1) * PAGE_SIZE;
  const pageRows = rows.slice(start, start + PAGE_SIZE);
  $('count').textContent = '筛选结果 ' + rows.length + ' / ' + DATA.results.length + ' 个客户 · 第 ' + state.page + ' / ' + pages + ' 页';
  $('pageInfo').textContent = state.page + ' / ' + pages;
  $('prev').disabled = state.page <= 1;
  $('next').disabled = state.page >= pages;
  if(!pageRows.length){ $('list').innerHTML = '<div class="empty">没有匹配的模拟对话</div>'; return; }
  $('list').innerHTML = pageRows.map((r, i) => {
    const idx = start + i + 1;
    const checks = r.checks || [];
    const turnsHtml = (r.turns || []).map(t => {
      const cust = '<div class="turn"><div class="speaker">客户 · 第 ' + t.turn + ' 轮</div><div class="msg cust">' + esc(t.customer) + (t.customerZh ? '<span class="zh">中文翻译：' + esc(t.customerZh) + '</span>' : '') + '</div></div>';
      const ais = (t.bubbles || []).map((b, bi) => '<div class="msg ai" style="margin-top:6px">' + esc(b.t) + (b.zh ? '<span class="zh">中文翻译：' + esc(b.zh) + '</span>' : '<span class="zh none">（该条无中文译文）</span>') + '</div>').join('');
      const cards = (t.cards || []).length ? '<div class="cards">' + t.cards.map(c => '<span class="pcard">实拍图：' + esc(c.caption || '') + (c.url ? ' · ' + esc(c.url) : '') + '</span>').join('') + '</div>' : '';
      const err = t.error || t.skipped ? '<div class="chkline">' + (t.error ? '错误：' + esc(t.error) : '') + (t.skipped ? ' 跳过：' + esc(t.skipped) : '') + '</div>' : '';
      return cust + '<div class="turn"><div class="speaker">AI（Gao · Orient Carry）</div>' + (ais || '<div class="msg ai"><span class="none">（本轮无回复）</span></div>') + cards + (t.needs_human ? '<div class="chkline">已标记待人工跟进</div>' : '') + err + '</div>';
    }).join('');
    return '<div class="scenario">' +
      '<div class="sc-head"><span class="sc-id">#' + idx + ' · ' + esc(r.id) + '</span>' +
      '<span class="tag ' + (r.source === 'real' ? 'real' : '') + '">' + (r.source === 'real' ? '真实归档' : '构造') + (r.archiveCode ? ' ' + esc(r.archiveCode) : '') + '</span>' +
      '<span class="tag">' + esc(r.name || '客户') + ' · ' + esc(r.country || '-') + ' · ' + esc(r.lang || '-') + '</span>' +
      '<span class="tag">' + esc(r.type || '-') + '</span>' +
      (checks.length ? '<span class="tag chk">告警 ' + checks.length + '</span>' : '<span class="tag clean">审计通过</span>') +
      (Number(r.missingZh || 0) ? '<span class="tag chk">缺译文 ' + r.missingZh + '</span>' : '') +
      '</div>' +
      (r.focus ? '<div class="sc-focus">' + esc(r.focus) + '</div>' : '') +
      '<div class="turns">' + (turnsHtml || '<div class="muted">无对话记录</div>') + '</div>' +
      (checks.length ? '<div class="chkline">审计告警：' + esc(checks.join(' · ')) + (r.fatal ? ' · 致命错误：' + esc(r.fatal) : '') + '</div>' : (r.fatal ? '<div class="chkline">致命错误：' + esc(r.fatal) + '</div>' : '')) +
      '</div>';
  }).join('');
}
['q','source','type','lang','chk'].forEach(id => { $(id).addEventListener('input', () => { state[id] = $(id).value; state.page = 1; render(); }); });
$('reset').addEventListener('click', () => { state = { q:'', source:'', type:'', lang:'', chk:'', page:1 }; ['q','source','type','lang','chk'].forEach(id => $(id).value=''); render(); });
$('prev').addEventListener('click', () => { if(state.page > 1){ state.page--; render(); window.scrollTo({top: 0, behavior: 'smooth'}); } });
$('next').addEventListener('click', () => { state.page++; render(); window.scrollTo({top: 0, behavior: 'smooth'}); });
render();
</script>
</body>
</html>`;

fs.writeFileSync(outFile, html, 'utf8');
console.log(JSON.stringify({ outFile, bytes: Buffer.byteLength(html), stats }, null, 1));