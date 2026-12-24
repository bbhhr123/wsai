// 第五轮两项局部收尾最小验证：临时隔离库 + 本地模拟通道；无真实模型/客户/外网。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const root = process.cwd();
const pkg = process.env.WSAI_V21_PACKAGE || path.resolve(root, '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1');
const out = process.env.WSAI_REPORT_DIR;
if (!out) throw new Error('WSAI_REPORT_DIR required');
const tmp = fs.mkdtempSync(path.join(out, 'tests', 'round5-'));
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: pkg, WSAI_KB_FILE: path.join(out, 'empty-kb.json'), LLM_API_KEY: 'disabled', WSAI_SIM_ONLY: '1', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1' });
let networkCalls = 0, modelCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw Error('QA offline: outbound blocked'); };
const { db, ...dbm } = await import('../src/db.js');
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
const { Hono } = await import('hono');
const { mountReplyLibrary } = await import('../src/reply-api.js');
const app = new Hono();
mountReplyLibrary(app, { curUser: () => ({ id: 1, role: 'owner', workspace_id: 'default' }), contactInScope: () => true });
store.initReplyConfig(true);
const seedRes = store.seedReplyIfEmpty('default', 0);
db.prepare('UPDATE reply_cards SET status=\'active\', seed_revision=revision WHERE id<>?').run(store.MANUAL_QUOTE_TEMPLATE_ID);
const TPL = store.MANUAL_QUOTE_TEMPLATE_ID;
let seq = 0;
const results = [];
const test = async (id, fn) => { const t0 = Date.now(); try { results.push({ id, elapsed_ms: 0, ...(await fn()) }); } catch (e) { results.push({ id, status: 'error', error: e.stack || e.message }); } results[results.length - 1].elapsed_ms = Date.now() - t0; };
const contact = () => { const id = 'R5-' + (++seq); dbm.touchContact(id, 'Mock', ''); dbm.updateContact(id, { workspace_id: 'default', status: 'human' }); return dbm.getContact(id); };
const api = async (url, body, method = 'POST') => { const r = await app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body || {}) }); return { status: r.status, body: await r.json() }; };
const outboxCount = () => db.prepare('SELECT COUNT(*) n FROM reply_outbox').get().n;
const taskCount = () => db.prepare('SELECT COUNT(*) n FROM reply_tasks').get().n;
const fields = (d) => ({ draft_id: d.id, idempotency_key: d.id + ':' + d.en_revision + ':' + d.paired_revision, zh_revision: d.zh_revision, en_revision: d.en_revision, paired_revision: d.paired_revision, zh_text: d.zh_text, en_text: d.en_text, message_watermark: d.message_watermark || '', asset_hash: d.asset_hash || '', confirm_state: d.confirm_state || '' });
const publicAssets = () => { store.patchSettings('default', { assets: { approved: true, products: { PUBLIC: { approved: true, label: 'Public', url: 'https://example.invalid/public', images: ['https://example.invalid/public.jpg'] } }, categories: {}, catalog_url: 'https://example.invalid/catalog.pdf', files: [] } }); store.patchSettings('default', {}, { approve: ['assets'] }); };
let ctxVm = null;

await test('01_PLAIN_GREETING_SIM_SEND', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' }); const d = r.body.draft;
  const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', fields(d));
  return { expected: '普通问候正常模拟发送', observed: { create_status: r.status, has_confirm_state: !!d?.confirm_state, has_asset_hash: d?.asset_hash !== undefined, send_status: z.status, send_ok: z.body.ok, outbox_delta: outboxCount() - before, outbox_en: z.body.outbox?.en_text || '' }, status: r.status === 200 && !!d?.confirm_state && d?.asset_hash !== undefined && z.status === 200 && z.body.ok === true && outboxCount() - before === 1 ? 'pass' : 'fail' };
});

await test('02_FRONTEND_MISSING_FIELDS_REFRESH_STOPS_FIRST_CLICK', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' }); const d = r.body.draft;
  const pairRes = await api(`/api/reply-library/drafts/${d.id}/mark-paired`, { zh_revision: d.zh_revision, en_revision: d.en_revision, zh_text: d.zh_text, en_text: d.en_text });
  const cur = pairRes.body.draft || d;
  const patch = await api('/api/reply-library/drafts/' + cur.id, { zh_text: cur.zh_text, en_text: 'Hi! Thank you for your inquiry.', base_zh_revision: cur.zh_revision, base_en_revision: cur.en_revision, base_zh_text: cur.zh_text, base_en_text: cur.en_text }, 'PATCH');
  const edited = patch.body.draft;
  const pairing = await api(`/api/reply-library/drafts/${cur.id}/mark-paired`, { zh_revision: edited.zh_revision, en_revision: edited.en_revision, zh_text: edited.zh_text, en_text: edited.en_text });
  const latest = pairing.body.draft;
  const cached = { ...cur }; delete cached.confirm_state; delete cached.asset_hash;
  const S = { draft: cached, draftVal: { ok: true }, chatJid: cur.customer_id, reqSeq: 1 };
  const src = fs.readFileSync('./public/reply-library.js', 'utf8');
  const start = src.indexOf("$('#dSend')?.addEventListener('click', async () => {"); const end = src.indexOf("    $('#dCopy')", start);
  if (start < 0 || end < 0) throw new Error('dSend handler not found');
  const code = src.slice(start, end);
  let handler = null; const toasts = []; const posts = []; let afterOps = 0;
  const box = { S, $: () => ({ addEventListener: (_event, h) => { handler = h; } }), token: () => ({ jid: S.chatJid, seq: S.reqSeq, id: S.draft?.id || '' }), still: (t) => S.chatJid === t.jid && S.reqSeq === t.seq && S.draft?.id === t.id, saveDraftText: async () => S.draft, setDraftFromServer: (rr) => { const view = { ...rr.draft }; if (rr.confirm_state) view.confirm_state = rr.confirm_state; if (rr.asset_hash !== undefined) view.asset_hash = rr.asset_hash; S.draft = view; S.draftVal = rr.validation || S.draftVal; }, api: async (url, opts) => { if (!opts) { const response = await app.request(url); return await response.json(); } posts.push({ url, payload: opts.body }); const response = await app.request(url, { method: opts.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body || {}) }); const json = await response.json(); if (!response.ok) { const e = new Error(json.error || 'api error'); e.data = json; throw e; } return json; }, toast: (m) => toasts.push(String(m)), afterOp: () => { afterOps++; }, clearDraftState: () => { S.draft = null; S.draftVal = null; }, loadContext: async () => {} };
  vm.runInNewContext(code, box); if (typeof handler !== 'function') throw new Error('handler not bound');
  const before = outboxCount(); await handler();
  const first = { user_saw_en: cur.en_text, cached_had_confirm: false, server_fresh_en: latest.en_text, after_click_en: S.draft?.en_text || '', after_click_confirm_state: !!S.draft?.confirm_state, after_click_asset_hash_present: S.draft?.asset_hash !== undefined, outbox_send_posts: posts.filter((p) => p.url.includes('/outbox/send')).length, outbox_delta: outboxCount() - before, toast: toasts.at(-1) || '', rendered_refresh: afterOps > 0 };
  ctxVm = { S, handler, toasts, posts, latest, cur, box };
  return { expected: '旧页面缺确认字段且服务器稿件已变化：首次点击只刷新显示并停止发送', observed: first, status: first.after_click_en === latest.en_text && first.after_click_confirm_state && first.outbox_send_posts === 0 && first.outbox_delta === 0 && first.rendered_refresh && /未发送|重新/.test(first.toast) ? 'pass' : 'fail' };
});

await test('03_USER_VIEWS_NEW_DRAFT_AND_CLICKS_AGAIN_SENDS', async () => {
  if (!ctxVm) return { expected: '用户查看新稿后再次点击可发送', observed: { error: '02 未初始化' }, status: 'fail' };
  const { S, handler, posts, latest } = ctxVm; const before = outboxCount(); await handler();
  const sendPosts = posts.filter((p) => p.url.includes('/outbox/send')); const last = sendPosts.at(-1);
  return { expected: '显示新稿后由用户再次点击发送成功', observed: { new_draft_en_visible: latest.en_text, second_click_en_sent: last?.payload?.en_text || '', second_click_posts: sendPosts.length, outbox_delta: outboxCount() - before, outbox_en: (() => { try { return db.prepare('SELECT en_text FROM reply_outbox ORDER BY rowid DESC LIMIT 1').get()?.en_text || ''; } catch { return ''; } })() }, status: sendPosts.length === 1 && last?.payload?.en_text === latest.en_text && outboxCount() - before === 1 ? 'pass' : 'fail' };
});

await test('04_MISSING_FIELDS_OLD_TOKEN_OLD_ASSET_HASH_AND_STALE_REJECTED', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' }); const d = r.body.draft;
  const base = fields(d); const out = {}; let ok = true;
  for (const k of ['confirm_state', 'zh_revision', 'en_revision', 'paired_revision', 'zh_text', 'en_text', 'asset_hash', 'message_watermark']) {
    const b = { ...base }; delete b[k]; const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', b); const pass = z.status === 400 && z.body.code === 'MISSING_CONFIRM_FIELDS' && outboxCount() === before; ok = ok && pass; out['missing_' + k] = { status: z.status, code: z.body.code, missing: z.body.missing, outbox_delta: outboxCount() - before, pass };
  }
  { const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', { draft_id: d.id, idempotency_key: 'bare-omit' }); const pass = z.status === 400 && z.body.code === 'MISSING_CONFIRM_FIELDS' && outboxCount() === before; ok = ok && pass; out.missing_all_bare = { status: z.status, code: z.body.code, missing: z.body.missing, outbox_delta: outboxCount() - before, pass }; }
  { const b = { ...base, confirm_state: 'OLD-TOKEN' }; const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', b); const pass = z.status === 409 && z.body.code === 'STALE_DRAFT' && /确认状态令牌/.test(z.body.error || '') && outboxCount() === before; ok = ok && pass; out.old_token = { status: z.status, code: z.body.code, error: z.body.error, outbox_delta: outboxCount() - before, pass }; }
  // 旧版本完整字段对照
  { const p = await api('/api/reply-library/drafts/' + d.id, { zh_text: d.zh_text, en_text: 'Hi! New version for stale test.', base_zh_revision: d.zh_revision, base_en_revision: d.en_revision, base_zh_text: d.zh_text, base_en_text: d.en_text }, 'PATCH'); const n = p.body.draft; await api(`/api/reply-library/drafts/${d.id}/mark-paired`, { zh_revision: n.zh_revision, en_revision: n.en_revision, zh_text: n.zh_text, en_text: n.en_text }); const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', base); const pass = z.status === 409 && z.body.code === 'STALE_DRAFT' && outboxCount() === before; ok = ok && pass; out.old_complete_version = { status: z.status, code: z.body.code, error: z.body.error, outbox_delta: outboxCount() - before, pass }; }
  // 旧素材摘要：使用公共产品图，不涉及本轮不处理的私人报价附件/普通文档别名
  publicAssets();
  { const c2 = contact(); const x = await api('/api/reply-library/drafts', { customer_id: c2.jid, zh_text: '你好', en_text: 'Hi', mark_paired: true }); const old = x.body.draft; const p = await api('/api/reply-library/drafts/' + old.id, { asset_ids: [{ id: 'PUBLIC', url: 'https://example.invalid/public.jpg' }], base_zh_revision: old.zh_revision, base_en_revision: old.en_revision }, 'PATCH'); const n = p.body.draft; const mp = await api(`/api/reply-library/drafts/${old.id}/mark-paired`, { zh_revision: n.zh_revision, en_revision: n.en_revision, zh_text: n.zh_text, en_text: n.en_text }); const cur = mp.body.draft; const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', { ...fields(cur), asset_hash: old.asset_hash }); const pass = z.status === 409 && z.body.code === 'STALE_DRAFT' && /绑定素材/.test(z.body.error || '') && outboxCount() === before; ok = ok && pass; out.old_asset_hash = { status: z.status, code: z.body.code, error: z.body.error, old_hash: old.asset_hash, new_hash: cur.asset_hash, outbox_delta: outboxCount() - before, pass }; }
  return { expected: '缺字段、旧令牌、旧素材摘要、旧版本均拒绝发送且不发件', observed: out, status: ok ? 'pass' : 'fail' };
});

await test('05_MANUAL_QUOTE_TEMPLATE_SEARCH_EDIT_BLOCK_AND_SIM_SEND', async () => {
  const outObs = {};
  const reseed = store.seedReplyIfEmpty('default', 0);
  const reensure = reseed.manual_quote_template || {};
  const countTpl = db.prepare("SELECT COUNT(*) n FROM reply_cards WHERE workspace_id='default' AND deleted_at=0 AND title_zh=?").get(store.MANUAL_QUOTE_TEMPLATE.title_zh).n;
  const card = store.getCard('default', TPL);
  outObs.template_exists_and_reused = { id: TPL, reensure_skipped: reensure.skipped === true, title_count: countTpl, status: card?.status, sendable: card?.sendable, asset_request: card?.asset_request || '', task_on_confirm: card?.task_on_confirm || '', action_type: card?.action_type || '', has_all_placeholders: ['manual.product', 'manual.currency', 'manual.unit_price', 'manual.unit', 'manual.quantity', 'manual.freight_terms'].every((k) => String(card?.zh || '').includes('{{' + k + '}}') && String(card?.en || '').includes('{{' + k + '}}')) };
  const search = await api('/api/reply-library/cards?q=' + encodeURIComponent('人工报价') + '&pageSize=20', undefined, 'GET');
  outObs.searchable = { status: search.status, total: search.body.total, found_template: (search.body.items || []).some((x) => x.id === TPL), top_id: search.body.items?.[0]?.id || '' };
  const ct = contact(); const cr = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: TPL, channel_account_id: 'sim' });
  const d = cr.body.draft; const baseTexts = { zh: d.zh_text, en: d.en_text };
  outObs.unfilled = { create_status: cr.status, validation_ok: cr.body.validation?.ok, errors: cr.body.validation?.errors || [], warnings: cr.body.validation?.warnings || [], sync_status: d.sync_status };
  { const before = outboxCount(); const z = await api('/api/reply-library/outbox/send', fields(d)); outObs.unfilled.send_attempt = { status: z.status, code: z.body.code, error: z.body.error, outbox_delta: outboxCount() - before }; }
  const zhFilled = '您好，以下是人工核对的文字报价：\n产品：防水双肩包\n币种：USD\n单价：12.50 / 件\n数量：500\n运费口径：不含运费，运费另行确认\n请人工核对以上信息后再确认。';
  const enFilled = 'Hello, here is the manually checked quote in text:\nProduct: Waterproof backpack\nCurrency: USD\nUnit price: 12.50 per piece\nQuantity: 500\nFreight terms: Excluding freight; shipping quoted separately\nPlease review these details manually before confirming.';
  const patch = await api('/api/reply-library/drafts/' + d.id, { zh_text: zhFilled, en_text: enFilled, base_zh_revision: d.zh_revision, base_en_revision: d.en_revision, base_zh_text: baseTexts.zh, base_en_text: baseTexts.en }, 'PATCH');
  const edited = patch.body.draft;
  outObs.edited = { patch_status: patch.status, validation_ok: patch.body.validation?.ok, risks: patch.body.validation?.risks || [], errors: patch.body.validation?.errors || [], still_placeholders: /\{\{[^}]+\}\}/.test(edited.zh_text) || /\{\{[^}]+\}\}/.test(edited.en_text) };
  const noRiskAck = await api(`/api/reply-library/drafts/${d.id}/mark-paired`, { zh_revision: edited.zh_revision, en_revision: edited.en_revision, zh_text: edited.zh_text, en_text: edited.en_text });
  outObs.pair_needs_manual_review = { status: noRiskAck.status, code: noRiskAck.body.code, risk_confirmation_required: noRiskAck.body.risk_confirmation_required === true };
  const pairedRes = await api(`/api/reply-library/drafts/${d.id}/mark-paired`, { confirm_risks: true, zh_revision: edited.zh_revision, en_revision: edited.en_revision, zh_text: edited.zh_text, en_text: edited.en_text });
  const paired = pairedRes.body.draft;
  outObs.paired = { status: pairedRes.status, sync_status: paired?.sync_status, validation_ok: pairedRes.body.validation?.ok, errors: pairedRes.body.validation?.errors || [] };
  const before = outboxCount(); const tasksBefore = taskCount(); const z = await api('/api/reply-library/outbox/send', fields(paired));
  const row = db.prepare('SELECT * FROM reply_outbox ORDER BY rowid DESC LIMIT 1').get();
  outObs.sent = { status: z.status, ok: z.body.ok, outbox_delta: outboxCount() - before, task_delta: taskCount() - tasksBefore, outbox_en_text: row?.en_text || '', asset_ids: row?.asset_ids || '', channel_message_id: row?.channel_message_id || '', payload: (() => { try { return JSON.parse(row?.payload || '{}'); } catch { return {}; } })() };
  const ok = outObs.template_exists_and_reused.id === TPL && outObs.template_exists_and_reused.reensure_skipped && outObs.template_exists_and_reused.title_count === 1 && outObs.template_exists_and_reused.has_all_placeholders && outObs.template_exists_and_reused.status === 'active' && !outObs.template_exists_and_reused.asset_request && !outObs.template_exists_and_reused.task_on_confirm && outObs.searchable.found_template && outObs.unfilled.create_status === 200 && outObs.unfilled.validation_ok === false && (outObs.unfilled.errors || []).some((e) => /未填充变量/.test(e)) && outObs.unfilled.send_attempt.status >= 400 && outObs.unfilled.send_attempt.outbox_delta === 0 && outObs.edited.patch_status === 200 && outObs.edited.still_placeholders === false && outObs.pair_needs_manual_review.status === 409 && outObs.pair_needs_manual_review.risk_confirmation_required === true && outObs.paired.status === 200 && outObs.paired.validation_ok === true && outObs.paired.sync_status === 'in_sync' && outObs.sent.status === 200 && outObs.sent.ok === true && outObs.sent.outbox_delta === 1 && outObs.sent.task_delta === 0 && outObs.sent.outbox_en_text === enFilled && outObs.sent.asset_ids === '[]' && String(outObs.sent.channel_message_id).startsWith('sim_');
  return { expected: '手工报价文字模板可检索、可编辑；未填完阻断；人工填写并核对确认后可模拟发送且无报价文件/任务', observed: outObs, status: ok ? 'pass' : 'fail' };
});

const pass = results.filter((x) => x.status === 'pass').length, fail = results.length - pass;
const report = { at: new Date().toISOString(), db_path: tmp, total: results.length, pass, fail, status: fail === 0 ? 'pass' : 'fail', model_calls: modelCalls, network_calls: networkCalls, seed: { template: seedRes.manual_quote_template, cards: db.prepare('SELECT COUNT(*) n FROM reply_cards').get().n }, results };
fs.writeFileSync(path.join(out, 'tests', 'round5-fixes.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ total: report.total, pass, fail, status: report.status, model_calls: modelCalls, network_calls: networkCalls, seed: report.seed }, null, 2));
for (const r of results.filter((x) => x.status !== 'pass')) console.log('FAIL', JSON.stringify(r));
db.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(fail ? 1 : 0);