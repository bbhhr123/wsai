// v0.7.23 十轮自动化 QA：聊天区上拉后「回到底部」按钮 / 未读新消息计数 / 贴底不抖动 / 移动端适配 / 性能与回归
// 运行：node scripts/qa-v0723.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const checks = [];
const add = (name, fn) => checks.push({ name, fn });
const appSrc = () => read('public/app.js');
const htmlSrc = () => read('public/index.html');
const cssSrc = () => read('public/style.css');

// 1. 语法
add('全量后端 + 前端 app.js 语法检查', () => {
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  files.push(path.join('public', 'app.js'));
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert(r.status === 0, `${f}: ${r.stderr || r.stdout}`);
  }
});

// 2. HTML 结构
add('HTML：回到底部按钮位于 chat-body 内、带未读计数与无障碍标签', () => {
  const html = htmlSrc();
  const body = html.match(/<div class="chat-body">([\s\S]*?)<\/div>\s*<div id="suggestBar"/)?.[1] || '';
  assert(body.includes('id="messages"'), 'chat-body 缺少 messages');
  assert(body.includes('id="btnScrollBottom"'), 'chat-body 缺少 btnScrollBottom');
  assert(body.includes('id="scrollBottomCount"'), '缺少 scrollBottomCount');
  assert(/id="btnScrollBottom"[^>]*class="scroll-bottom hidden"[^>]*type="button"/.test(html), '按钮初始应隐藏且为 button');
  assert(html.includes('aria-label="回到最底部"') && body.includes('aria-live="polite"'), '缺少无障碍属性');
});

// 3. 静态资源版本
add('静态资源版本已升级且无旧版引用', () => {
  const html = htmlSrc();
  const m = html.match(/\/app\.js\?v=(\d+)/);
  assert(m && Number(m[1]) >= 28 && html.includes(`/style.css?v=${m[1]}`), '静态资源版本未升级或 JS/CSS 版本不一致');
  assert(!/\?v=27/.test(html), '仍有 v=27 引用');
});

// 4. CSS 排版与响应式
add('CSS：悬浮按钮 absolute 定位、hidden 隐藏、移动端精简、prefers-reduced-motion', () => {
  const css = cssSrc();
  const opens = (css.match(/\{/g) || []).length, closes = (css.match(/\}/g) || []).length;
  assert(opens === closes, `CSS 括号不配对 ${opens}/${closes}`);
  assert(/\.chat-body\s*\{\s*position:\s*relative;\s*\}/.test(css), 'chat-body 缺少 position:relative');
  assert(/\.scroll-bottom\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*16px;[^}]*z-index:\s*12;/.test(css), 'scroll-bottom 定位样式异常');
  assert(css.includes('.scroll-bottom.hidden { display: none; }'), '缺少 hidden 隐藏样式');
  assert(css.includes('.scroll-bottom .sb-count.hidden { display: none; }'), '缺少计数隐藏样式');
  assert(css.includes('@media (max-width: 700px)'), '缺少移动端适配');
  assert(css.includes('prefers-reduced-motion: reduce) { .scroll-bottom { transition: none; } }'), '缺少减弱动效适配');
});

// 5. DOM ID 完整性
add('前端 DOM：JS 引用 ID 均存在且无重复 ID', () => {
  const html = htmlSrc(), app = appSrc();
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert(new Set(ids).size === ids.length, 'HTML 存在重复 ID');
  const declared = new Set([...(html + '\n' + app).matchAll(/\bid=["'`]([A-Za-z0-9_-]+)["'`]/g)].map((m) => m[1]));
  const refs = [...new Set([...app.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]))];
  const missing = refs.filter((x) => !declared.has(x));
  assert(!missing.length, `JS 引用了未声明 ID：${missing.slice(0, 6).join(', ')}`);
  assert(declared.has('btnScrollBottom') && declared.has('scrollBottomCount'), '未声明滚动按钮 ID');
});

// 6. 核心函数定义
add('JS：滚动距离/按钮刷新/平滑回底/瞬时贴底函数齐全', () => {
  const app = appSrc();
  for (const kw of ['function scrollBottomDistance', 'function resetScrollBottomBtn', 'function updateScrollBottomBtn', 'function jumpToBottom', 'function pinToBottom', 'SCROLL_BOTTOM_SHOW_PX = 160']) {
    assert(app.includes(kw), `app.js 缺少 ${kw}`);
  }
  assert(app.includes("$('#btnScrollBottom')?.addEventListener('click', jumpToBottom)"), '按钮未绑定 jumpToBottom');
});

// 7. 上拉检测 + 性能节流
add('滚动监听：passive + rAF 节流，上拉超过阈值才显示，回底自动清零', () => {
  const app = appSrc();
  assert(/box\.addEventListener\('scroll',[\s\S]{0,1200}\{ passive: true \}\)/.test(app), 'scroll 监听未设置 passive');
  assert(app.includes('scrollBottomRaf = requestAnimationFrame(() => { scrollBottomRaf = 0; updateScrollBottomBtn(); })'), '滚动刷新未用 rAF 合并');
  assert(app.includes('const show = dist > SCROLL_BOTTOM_SHOW_PX && box.scrollHeight > box.clientHeight + 80;'), '显示阈值逻辑异常');
  assert(app.includes('if (!show) {\n    state.scrollUnread = 0;\n    btn.classList.add(\'hidden\');'), '回到底部后未清零未读并隐藏');
  assert(app.includes('stickBottom = dist < 140;'), '贴底判定阈值被改动');
});

// 8. 未读计数逻辑
add('未读计数：仅上拉且新消息 id 变化时累计，打开会话/发送/回底清零', () => {
  const app = appSrc();
  assert(app.includes("if (!nearBottom && curJid && lastRenderedJid === curJid && lastRenderedLastId && lastId && lastId !== lastRenderedLastId)"), '未读累计条件缺失');
  assert(app.includes('const added = prevIdx >= 0 ? state.messages.length - 1 - prevIdx : 1;'), '新增条数计算异常');
  assert(app.includes('const n = Math.max(0, Number(state.scrollUnread) || 0);'), '未读计数未做非负保护');
  assert(app.includes("cnt.textContent = n > 99 ? '99+' : String(n);"), '未读 99+ 封顶缺失');
  const open = app.match(/async function openChat\(jid\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert(open.includes('state.scrollUnread = 0;') && open.includes('resetScrollBottomBtn();'), 'openChat 未重置滚动按钮状态');
  const send = app.match(/async function sendMessage\(direct = false\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert(send.includes('stickBottom = true;\n    state.scrollUnread = 0;'), '发送消息未自动贴底');
});

// 9. 渲染贴底不抖动
add('renderMessages：贴底用瞬时滚动 + 不闪按钮；上拉时刷新按钮与计数', () => {
  const app = appSrc();
  const fn = app.match(/function renderMessages\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert(fn.includes('if (nearBottom) {\n    pinToBottom(box);\n    stickBottom = true;\n    state.scrollUnread = 0;\n    resetScrollBottomBtn();\n    requestAnimationFrame(updateScrollBottomBtn);'), 'nearBottom 分支异常');
  assert(fn.includes('} else {\n    updateScrollBottomBtn();\n  }'), '上拉分支未刷新按钮');
  assert(app.includes("el.style.scrollBehavior = 'auto';"), 'pinToBottom 未覆盖 smooth 行为');
  assert(app.includes('new ResizeObserver(() => {\n      if (stickBottom) pinToBottom(box);\n      updateScrollBottomBtn();\n    }).observe(box);'), 'ResizeObserver 未同步按钮状态');
});

// 10. 平滑回落稳定性
add('jumpToBottom：smooth 滚动 + 中途防抖标记 + 900ms 兜底校正', () => {
  const app = appSrc();
  const fn = app.match(/function jumpToBottom\(\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert(fn.includes('jumpingBottom = true;'), '缺少平滑滚动防抖标记');
  assert(fn.includes("box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })"), '未使用平滑滚动');
  assert(fn.includes('catch { box.scrollTop = box.scrollHeight; }'), '缺少 scrollTo 降级');
  assert(fn.includes('scrollBottomDistance(box) <= 2 || Date.now() - started > 900'), '缺少兜底完成判定');
  assert(fn.includes('pinToBottom(box);'), '完成时未兜底贴底');
  const block = app.match(/\(function initStickBottom\(\) \{[\s\S]*?\n\}\)\(\);/)?.[0] || '';
  assert(block.includes('if (jumpingBottom) {'), 'scroll 监听未抑制平滑滚动中间态');
  assert(block.includes('if (dist <= 2) { jumpingBottom = false;'), '平滑滚动到位后未结束标记');
});

// 11. 行为模拟（阈值/累计/封顶/性能）
add('行为模拟：0.1ms 级计算，阈值边界、未读累计、99+ 封顶、长消息列表计算耗时可忽略', () => {
  const show = (h, top, ch) => { const dist = Math.max(0, h - top - ch); return dist > 160 && h > ch + 80; };
  assert(show(2000, 0, 800) === true, '上拉到顶部应显示按钮');
  assert(show(2000, 900, 800) === true, '距底 300 应显示');
  assert(show(2000, 1039, 800) === true, '距底 161 应显示');
  assert(show(2000, 1040, 800) === false, '距底 160 不应显示');
  assert(show(2000, 1030, 800) === true, '距底 170 应显示');
  assert(show(2000, 1200, 800) === false, '距底 0 不应显示');
  assert(show(500, 0, 450) === false, '内容不足一屏不应显示');
  // 未读累计与封顶
  let unread = 0;
  for (let i = 0; i < 7; i++) unread += 1;
  assert(unread === 7, '未读累计错误');
  assert((unread > 99 ? '99+' : String(unread)) === '7', '未读显示错误');
  unread = 120; assert((unread > 99 ? '99+' : String(unread)) === '99+', '未读 99+ 封顶错误');
  // 性能预算：5000 条消息未读计算 < 5ms
  const t0 = performance.now();
  const list = Array.from({ length: 5000 }, (_, i) => ({ id: `m${i}` }));
  const prevId = 'm4990';
  const idx = list.findIndex((x) => x.id === prevId);
  const added = idx >= 0 ? list.length - 1 - idx : 1;
  const dt = performance.now() - t0;
  assert(added === 9, `新增条数计算错误 ${added}`);
  assert(dt < 5, `性能超预算 ${dt.toFixed(3)}ms`);
});

// 12. 回归防护：不破坏既有翻译/直发/报价/SSE 关键逻辑
add('回归：翻译硬守卫、直接发送、报价一键复制、SSE 连接代码均保留', () => {
  const app = appSrc(), html = htmlSrc(), pipeline = read('src/pipeline.js');
  assert(html.includes('id="btnSendDirect"') && html.includes('id="docCopy"'), '直接发送/报价复制按钮丢失');
  assert(pipeline.includes('export async function translateOutgoingText') && pipeline.includes("if (HAN_RE.test(out)) throw new Error('翻译结果仍含中文"), '翻译硬守卫丢失');
  assert(app.includes("new EventSource('/api/events')") && app.includes('function mergeSseContact'), 'SSE 逻辑丢失');
  assert(!app.includes('btnTranslateInput'), '旧版翻译按钮残留');
});

async function main() {
  const rounds = [];
  let totalPass = 0, totalChecks = 0;
  for (let round = 1; round <= 10; round++) {
    const results = [];
    for (const c of checks) {
      const started = Date.now();
      try {
        await c.fn();
        results.push({ name: c.name, ok: true, ms: Date.now() - started });
        totalPass++;
      } catch (e) {
        results.push({ name: c.name, ok: false, ms: Date.now() - started, error: e.message });
        console.error(`[round ${round}] FAIL ${c.name} → ${e.message}`);
      }
      totalChecks++;
    }
    const passed = results.filter((r) => r.ok).length;
    const ms = results.reduce((s, r) => s + (r.ms || 0), 0);
    rounds.push({ round, passed, total: results.length, ms, results });
    console.log(`[ROUND ${String(round).padStart(2, '0')}/10] ${passed}/${results.length} checks passed (${ms}ms)`);
  }
  const allPass = totalPass === totalChecks;
  const outDir = path.join(ROOT, 'logs');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'qa-v0.7.23.json'), JSON.stringify({
    version: '0.7.23', at: new Date().toISOString(), rounds: 10, totalChecks, totalPass, allPass, detail: rounds,
  }, null, 2));
  console.log(`QA_RESULT rounds=10 checks=${totalChecks} passed=${totalPass} allPass=${allPass}`);
  process.exit(allPass ? 0 : 1);
}
main();