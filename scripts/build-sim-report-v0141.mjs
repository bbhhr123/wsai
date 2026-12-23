// 生成 v0.14.1 GLM 多轮模拟复盘报告（单文件 HTML + Markdown，原生对话 + 中文翻译）。
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2] || 'logs/sim-adaptive-v0133-rerun11.json';
const outHtml = process.argv[3] || 'logs/sim-report-v0141.html';
const outMd = outHtml.replace(/\.html?$/i, '.md');
const data = JSON.parse(fs.readFileSync(path.resolve(src), 'utf8'));
const results = (data.results || []).filter(Boolean);
const failed = results.filter((r) => (r.checks || []).length > 0);
const totalChecks = results.reduce((n, r) => n + (r.checks || []).length, 0);
const totalTurns = results.reduce((n, r) => n + (r.turns || []).length, 0);
const totalBubbles = results.reduce((n, r) => n + (r.turns || []).reduce((m, t) => m + (t.bubbles || []).length, 0), 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = (s) => esc(s).replace(/\n/g, '<br>');

const addedRules = [
  ['通用', '客户要求 30% 定金或担心 100% 预付风险：先共情，再明确 no deposit / 100% before shipment，用发货前实拍视频、第三方验货选项降低顾虑，绝不承诺定金或退款。'],
  ['通用', '客户一次问交期、付款、实拍等多问题必须逐条回答；交期用 around a month 模糊表达，运费按运输方式和地址由团队确认。'],
  ['通用', '客户拿竞品报价或问“同样 PU 为什么更贵”：可评论客户说的数字但不现场报价，转同材质同风格对比与工艺差异，请选 2–3 款后报价。'],
  ['通用', '客户重复问题或说“你没回答我”：先承认并直球回答核心问题，不用 MOQ 模板覆盖付款/交期/保障问题。'],
  ['通用', '客户说了女包/女士包等大类后禁止再追问托特/斜挎/单肩等细分款式；长对话要按完整历史判断，不能只记最近 24 条。'],
  ['通用', '供应商/同行来推销拉链五金：礼貌认可并转采购团队，不变成采购方追问底价，不泄露订单信息。'],
  ['通用', '知识库只作底线约束，AI 要读完整历史自然发挥，不能机械套模板或重复问已知信息。'],
  ['箱包', '女包大品类直接给 Women’s Bags 分类/实拍并问看中哪 2–3 款或数量，不先问细分款。'],
  ['箱包', '价格异议（$6 PU 托特）先确认同材质同规格，再讲缝线/五金/里布/工艺差异，发真实类似款。'],
  ['箱包', '交期+付款组合：先答 around a month、运费待团队确认，再答 no deposit / 100% before shipment 与发货前实拍验货。'],
  ['箱包', '混款 MOQ：整单 300 件、每款 30 件可混款；客户在问付款/交期/保障等其它主题时不用 MOQ 模板覆盖回答。'],
];

const md = [];
md.push('# WSAI v0.14.1 GLM 多轮模拟复盘报告');
md.push('');
md.push(`- 运行时间：${data.runAt || ''}`);
md.push(`- 模型：${data.model || ''}`);
md.push(`- 场景：${results.length} 个，对话轮次：${totalTurns}，AI 气泡：${totalBubbles}`);
md.push(`- 自动审计问题：${totalChecks} 个（${failed.length} 个场景）`);
md.push('');

let cards = '';
for (const [i, r] of results.entries()) {
  const checks = r.checks || [];
  const turns = r.turns || [];
  const hist = r.preloadedHistory || [];
  md.push(`## ${i + 1}. ${r.id} · ${r.title}（${r.name} / ${r.country} / ${r.lang}）`);
  md.push(`- 检查：${checks.length ? checks.join('; ') : '通过（0 项问题）'} | 结束：${r.endReason || (r.done ? 'done' : '')}`);
  md.push('');
  for (const t of turns) {
    md.push(`**客户（第 ${t.turn} 轮）**：${t.customer}`);
    md.push(`> ${t.customerZh || ''}`);
    for (const b of t.bubbles || []) {
      if (/^https?:\/\//i.test(String(b.t || '').trim())) { md.push(`**AI 链接**：${b.t}`); continue; }
      md.push(`**AI**：${b.t}`);
      md.push(`> ${b.zh || ''}`);
    }
    md.push('');
  }
  const turnHtml = turns.map((t) => {
    const cust = `<div class="msg in"><div class="who">客户 · 第 ${t.turn} 轮</div><div class="orig">${nl(t.customer)}</div><div class="zh">${nl(t.customerZh || '')}</div></div>`;
    const ai = (t.bubbles || []).map((b) => {
      if (/^https?:\/\//i.test(String(b.t || '').trim())) return `<div class="msg out"><div class="who">AI · 链接</div><div class="orig link">${nl(b.t)}</div></div>`;
      return `<div class="msg out"><div class="who">AI</div><div class="orig">${nl(b.t)}</div><div class="zh">${nl(b.zh || '')}</div></div>`;
    }).join('');
    return `<div class="turn"><div class="turn-no">Turn ${t.turn}</div>${cust}${ai}</div>`;
  }).join('');
  const histHtml = hist.length ? `<details class="hist"><summary>查看预置历史对话（${hist.length} 条）</summary><div class="hist-body">${hist.map((m) => `<div class="hrow ${m.dir === 'in' ? 'hin' : 'hout'}"><span>${m.dir === 'in' ? '客户' : 'AI'}</span>${nl(m.text || '')}</div>`).join('')}</div></details>` : '';
  cards += `<article class="card ${checks.length ? 'bad' : 'ok'}" data-bad="${checks.length ? '1' : '0'}" data-lang="${esc(r.lang)}" id="s-${esc(r.id)}">
    <header><div><span class="sid">${esc(r.id)}</span><h3>${esc(r.title)}</h3><p class="meta">${esc(r.name)} · ${esc(r.country)} · ${esc(r.lang)} · ${esc(r.type)} · 结束：${esc(r.endReason || '')}</p></div>
    <div class="badge ${checks.length ? 'b-bad' : 'b-ok'}">${checks.length ? `${checks.length} 项问题` : '通过 · 0 问题'}</div></header>
    ${checks.length ? `<div class="checks">${checks.map((c) => `<code>${esc(c)}</code>`).join('')}</div>` : ''}
    ${histHtml}
    <div class="turns">${turnHtml}</div>
  </article>`;
}

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WSAI v0.14.1 · GLM 多轮模拟复盘报告</title>
<style>
:root{--bg:#070b15;--panel:#0f1626;--line:#243049;--txt:#e6edf7;--mut:#94a3b8;--acc:#60a5fa;--ok:#34d399;--bad:#f87171;--in:#1b2438;--out:#12233a}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1100px 500px at 15% -10%,#1b2a55 0,transparent 60%),var(--bg);color:var(--txt);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:26px;margin:0 0 6px}h2{font-size:19px;margin:30px 0 12px}h3{margin:2px 0 4px;font-size:17px}
.sub{color:var(--mut);margin:0 0 18px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:18px 0}
.stat{background:linear-gradient(180deg,#121b2e,#0d1423);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.stat b{display:block;font-size:24px;color:#fff}.stat span{color:var(--mut);font-size:12px}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 18px}
button.filter{background:#111a2c;color:var(--txt);border:1px solid var(--line);border-radius:99px;padding:7px 14px;cursor:pointer;font-size:13px}
button.filter.active{border-color:var(--acc);background:#13294a;color:#bfdbfe}
.rules{background:#0d1525;border:1px solid var(--line);border-radius:14px;padding:14px 18px}
.rules li{margin:7px 0;color:#cbd5e1}.rules b{color:var(--acc)}
.card{background:linear-gradient(180deg,#101929,#0b1220);border:1px solid var(--line);border-radius:16px;padding:16px 18px;margin:14px 0;scroll-margin-top:12px}
.card.bad{border-color:#7f1d1d}.card header{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}
.sid{display:inline-block;font:600 12px/1.4 ui-monospace,monospace;color:#93c5fd;background:#13233d;border:1px solid #1e3a5f;border-radius:6px;padding:1px 7px;margin-right:6px}
.meta{color:var(--mut);font-size:12px;margin:0}.badge{white-space:nowrap;border-radius:99px;padding:4px 10px;font-size:12px;font-weight:600}
.b-ok{background:#0c2f27;color:var(--ok);border:1px solid #166534}.b-bad{background:#3a1414;color:#fca5a5;border:1px solid #7f1d1d}
.checks{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap}.checks code{background:#3a1414;color:#fca5a5;border-radius:6px;padding:2px 7px;font-size:12px}
.hist{margin:10px 0;border:1px dashed #2a3a55;border-radius:10px;padding:8px 10px;background:#0a101c}.hist summary{cursor:pointer;color:#93c5fd;font-size:13px}
.hist-body{max-height:320px;overflow:auto;margin-top:8px;display:flex;flex-direction:column;gap:6px}.hrow{font-size:12px;padding:6px 8px;border-radius:8px;background:#0d1524}.hrow span{display:inline-block;min-width:38px;color:var(--mut);margin-right:6px}.hout{background:#0f1c2e}
.turns{display:flex;flex-direction:column;gap:10px;margin-top:10px}.turn{position:relative;border-left:2px solid #1e293b;padding-left:14px;display:flex;flex-direction:column;gap:7px}.turn-no{color:#64748b;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.msg{border-radius:12px;padding:9px 12px;max-width:92%;border:1px solid #1f2c44}.msg.in{background:var(--in);align-self:flex-start}.msg.out{background:var(--out);border-color:#1d3b5c;align-self:flex-end}
.who{font-size:11px;color:#93c5fd;margin-bottom:2px;font-weight:600}.orig{white-space:normal;word-break:break-word}.zh{color:#9fb0c8;font-size:13px;margin-top:5px;border-top:1px dashed #26364f;padding-top:4px}.link{color:#7dd3fc;word-break:break-all}
footer{color:var(--mut);font-size:12px;margin-top:28px;text-align:center}
@media(max-width:640px){.wrap{padding:18px 12px 40px}.msg{max-width:100%}h1{font-size:21px}}
</style></head><body><div class="wrap">
<h1>WSAI v0.14.1 · GLM 多轮模拟复盘报告</h1>
<p class="sub">最终代码 + 融合知识库实测 · 运行时间：${esc(data.runAt || '')} · 模型：${esc(data.model || '')}</p>
<div class="stats">
<div class="stat"><b>${results.length}</b><span>模拟场景</span></div>
<div class="stat"><b>${totalTurns}</b><span>客户轮次</span></div>
<div class="stat"><b>${totalBubbles}</b><span>AI 回复气泡</span></div>
<div class="stat"><b style="color:${totalChecks ? '#f87171' : '#34d399'}">${totalChecks}</b><span>自动审计问题（${failed.length} 个场景）</span></div>
<div class="stat"><b>7 + 4</b><span>本轮新增知识库规则（通用 + 箱包）</span></div>
</div>
<h2>本轮模拟结论 → 已写入知识库</h2>
<div class="rules"><ol>${addedRules.map(([k, r]) => `<li><b>[${esc(k)}]</b> ${esc(r)}</li>`).join('')}</ol>
<p class="sub" style="margin:10px 0 0">知识库版本：general v22（${56} 条复盘规则） / bags v12（${30} 条复盘规则）；source = sim-adaptive-v0.14.1-20261223。</p></div>
<h2>全部模拟对话（原文 + 中文翻译）</h2>
<div class="toolbar"><button class="filter active" data-f="all">全部 ${results.length}</button><button class="filter" data-f="ok">通过 ${results.length - failed.length}</button><button class="filter" data-f="bad">有问题 ${failed.length}</button></div>
<div id="list">${cards}</div>
<footer>WSAI v0.14.1 · 完整对话与中文翻译已保存在 logs/sim-report-v0141.md 与原始 JSON</footer>
</div>
<script>
const btns=document.querySelectorAll('button.filter'),cards=document.querySelectorAll('article.card');
btns.forEach(b=>b.addEventListener('click',()=>{btns.forEach(x=>x.classList.remove('active'));b.classList.add('active');const f=b.dataset.f;cards.forEach(c=>{c.style.display=f==='all'||(f==='bad'?c.dataset.bad==='1':c.dataset.bad==='0')?'':'none';});}));
</script></body></html>`;

fs.writeFileSync(path.resolve(outHtml), html, 'utf8');
fs.writeFileSync(path.resolve(outMd), md.join('\n'), 'utf8');
console.log(`report: ${outHtml} (${Buffer.byteLength(html)} bytes), md: ${outMd}`);
console.log(`scenarios=${results.length} turns=${totalTurns} bubbles=${totalBubbles} checks=${totalChecks} failed=${failed.map((r) => r.id).join(',') || 'none'}`);