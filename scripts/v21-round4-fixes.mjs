// 第四轮两处修复最小验收：临时隔离库 + 本地模拟通道；无真实网络/模型/客户发送。
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const pkg = process.env.WSAI_V21_PACKAGE || path.resolve(root, '..', 'WSAI-人工快捷回复-本地推荐交付-v2.1');
const out = process.env.WSAI_REPORT_DIR;
if (!out) throw new Error('WSAI_REPORT_DIR required');
const tmp = fs.mkdtempSync(path.join(out, 'tests', 'round4-'));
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
const imp = store.previewImport('default', { sourceDir: pkg });
store.commitImport('default', { importId: imp.import_id, sourceDir: pkg });
db.prepare("UPDATE reply_cards SET status='active', seed_revision=revision").run();
const results = [];
let seq = 0;
const test = async (id, fn) => {
  const t0 = Date.now();
  try { results.push({ id, elapsed_ms: 0, ...(await fn()) }); }
  catch (e) { results.push({ id, status: 'error', error: e.stack || e.message }); }
  results[results.length - 1].elapsed_ms = Date.now() - t0;
};
const contact = () => { const id = 'R4-' + (++seq); dbm.touchContact(id, 'Mock', ''); dbm.updateContact(id, { workspace_id: 'default', status: 'human' }); return dbm.getContact(id); };
const api = async (url, body, method = 'POST') => { const r = await app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.json() }; };
const outboxCount = () => db.prepare('SELECT COUNT(*) n FROM reply_outbox').get().n;
const quoteSettings = (ct, files) => { store.patchSettings('default', { assets: { approved: true, products: { PUBLIC: { approved: true, label: 'Public', url: 'https://example.invalid/public', images: ['https://example.invalid/public.jpg'] } }, categories: {}, catalog_url: 'https://example.invalid/catalog.pdf', files } }); store.patchSettings('default', {}, { approve: ['assets'] }); };
const quoteEv = (ct, opp, ref, ver) => { store.upsertEvidence('default', ct.jid, opp, [{ field_key: 'quote.approved_current', state: 'true', value: '' }, { field_key: 'quote.reference', state: 'true', value: ref }, { field_key: 'quote.version', state: 'true', value: ver }], 1); };
const mkFree = (ct, opp, assets) => store.createDraft('default', { customer_id: ct.jid, opportunity_id: opp, channel_account_id: 'sim', zh_text: '你好', en_text: 'Hi', asset_ids: assets, policy_version: store.getSettings('default').policy_version });

await test('01_CREATE_PLAIN_GREETING_SEND', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' });
  const d = r.body.draft; const before = outboxCount();
  const hasFields = !!d.confirm_state && d.asset_hash !== undefined;
  const z = await api('/api/reply-library/outbox/send', { draft_id: d.id, zh_revision: d.zh_revision, en_revision: d.en_revision, paired_revision: d.paired_revision, zh_text: d.zh_text, en_text: d.en_text, message_watermark: d.message_watermark || '', asset_hash: d.asset_hash, confirm_state: d.confirm_state, idempotency_key: 'r4-plain-' + ct.jid });
  return { expected: '新建普通问候草稿直接发送成功', observed: { create_status: r.status, validation_ok: r.body.validation?.ok, paired: d.sync_status, has_confirm_fields: hasFields, send_status: z.status, sent: !!z.body.ok, outbox_delta: outboxCount() - before }, status: hasFields && z.status === 200 && z.body.ok && outboxCount() - before === 1 ? 'pass' : 'fail' };
});

await test('02_EDIT_THEN_REPAIR_SEND', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' }); const d = r.body.draft;
  const p = await api('/api/reply-library/drafts/' + d.id, { zh_text: '你好！请问想找什么产品？', en_text: 'Hi! Which products are you looking for?', base_zh_revision: d.zh_revision, base_en_revision: d.en_revision, base_zh_text: d.zh_text, base_en_text: d.en_text }, 'PATCH');
  const pd = p.body.draft; const hasFields = !!pd?.confirm_state && pd.asset_hash !== undefined;
  const mp = await api('/api/reply-library/drafts/' + d.id + '/mark-paired', { zh_revision: pd.zh_revision, en_revision: pd.en_revision, zh_text: pd.zh_text, en_text: pd.en_text });
  const md = mp.body.draft; const before = outboxCount();
  const z = await api('/api/reply-library/outbox/send', { draft_id: md.id, zh_revision: md.zh_revision, en_revision: md.en_revision, paired_revision: md.paired_revision, zh_text: md.zh_text, en_text: md.en_text, message_watermark: md.message_watermark || '', asset_hash: md.asset_hash, confirm_state: md.confirm_state, idempotency_key: 'r4-edit-' + ct.jid });
  return { expected: '修改后重新配对发送成功', observed: { patch_status: p.status, patch_has_confirm_fields: hasFields, marked: mp.status, paired: md.sync_status, send_status: z.status, sent: !!z.body.ok, outbox_delta: outboxCount() - before }, status: hasFields && z.status === 200 && z.body.ok ? 'pass' : 'fail' };
});

await test('03_STALE_OLD_VERSION_REJECTED', async () => {
  const ct = contact(); const r = await api('/api/reply-library/drafts', { customer_id: ct.jid, card_id: 'G001-A', channel_account_id: 'sim' }); const old = r.body.draft;
  const p = await api('/api/reply-library/drafts/' + old.id, { zh_text: '你好！请问想找什么产品？', en_text: 'Hi! Which products are you looking for?', base_zh_revision: old.zh_revision, base_en_revision: old.en_revision, base_zh_text: old.zh_text, base_en_text: old.en_text }, 'PATCH');
  const before = outboxCount();
  const z = await api('/api/reply-library/outbox/send', { draft_id: old.id, zh_revision: old.zh_revision, en_revision: old.en_revision, paired_revision: old.paired_revision, zh_text: old.zh_text, en_text: old.en_text, asset_hash: old.asset_hash, confirm_state: old.confirm_state, idempotency_key: 'r4-stale-' + ct.jid });
  return { expected: '用旧版本草稿参数发送返回409，不写发件箱', observed: { patch_status: p.status, send_status: z.status, code: z.body.code, outbox_delta: outboxCount() - before }, status: z.status === 409 && z.body.code === 'STALE_DRAFT' && outboxCount() === before ? 'pass' : 'fail' };
});

await test('04_FREE_CURRENT_QUOTE_SEND', () => {
  const ct = contact(); quoteSettings(ct, [{ id: 'CURRENT', type: 'quote_document', approved: true, url: 'https://example.invalid/current.pdf', customer_id: ct.jid, opportunity_id: 'OP', quote_reference: 'CURRENT-Q', version: 'v2' }]); quoteEv(ct, 'OP', 'CURRENT-Q', 'v2');
  const d = mkFree(ct, 'OP', [{ id: 'CURRENT', url: 'https://example.invalid/current.pdf' }]); store.updateDraft('default', d.id, { mark_paired: true });
  const rv = brain.reviewDraftForSend('default', d.id); const before = outboxCount(); let z; try { z = brain.sendViaSimulator('default', { draftId: d.id, idempotencyKey: 'r4-cur-' + ct.jid }); } catch (e) { z = { ok: false, error: e.message }; }
  return { expected: '自由稿绑定当前客户/商机/CURRENT-Q/v2 报价附件可发送', observed: { review_ok: rv.ok, review_errors: rv.errors, sent: z.ok === true, outbox_delta: outboxCount() - before }, status: rv.ok && z.ok === true && outboxCount() - before === 1 ? 'pass' : 'fail' };
});

await test('05_FREE_OLD_QUOTE_VERSION_REJECTED', () => {
  const ct = contact(); quoteSettings(ct, [{ id: 'STALE', type: 'quote_document', approved: true, url: 'https://example.invalid/stale.pdf', customer_id: ct.jid, opportunity_id: 'OP', quote_reference: 'OLD-Q', version: 'v1' }]); quoteEv(ct, 'OP', 'CURRENT-Q', 'v2');
  const d = mkFree(ct, 'OP', [{ id: 'STALE', url: 'https://example.invalid/stale.pdf' }]); store.updateDraft('default', d.id, { mark_paired: true });
  const rv = brain.reviewDraftForSend('default', d.id); const before = outboxCount(); let err = ''; try { brain.sendViaSimulator('default', { draftId: d.id, idempotencyKey: 'r4-old-' + ct.jid }); } catch (e) { err = e.message; }
  return { expected: '旧报价版本/旧报价号附件被拒绝且不发件', observed: { review_ok: rv.ok, errors: rv.errors, send_error: err, outbox_delta: outboxCount() - before }, status: !rv.ok && /报价|范围|不一致|批准|失效/.test(rv.errors.join(' ')) && outboxCount() - before === 0 ? 'pass' : 'fail' };
});

await test('06_FREE_CROSS_OPPORTUNITY_QUOTE_REJECTED', () => {
  const ct = contact(); quoteSettings(ct, [{ id: 'OTHER-OP', type: 'quote_document', approved: true, url: 'https://example.invalid/other-opp.pdf', customer_id: ct.jid, opportunity_id: 'OTHER-OP', quote_reference: 'CURRENT-Q', version: 'v2' }]); quoteEv(ct, 'OP', 'CURRENT-Q', 'v2');
  const d = mkFree(ct, 'OP', [{ id: 'OTHER-OP', url: 'https://example.invalid/other-opp.pdf' }]); store.updateDraft('default', d.id, { mark_paired: true });
  const rv = brain.reviewDraftForSend('default', d.id); const before = outboxCount(); let err = ''; try { brain.sendViaSimulator('default', { draftId: d.id, idempotencyKey: 'r4-xopp-' + ct.jid }); } catch (e) { err = e.message; }
  return { expected: '其他商机的私人报价附件被拒绝', observed: { review_ok: rv.ok, errors: rv.errors, send_error: err, outbox_delta: outboxCount() - before }, status: !rv.ok && outboxCount() - before === 0 ? 'pass' : 'fail' };
});

await test('07_FREE_MISSING_OPPORTUNITY_QUOTE_REJECTED', () => {
  const ct = contact(); quoteSettings(ct, [{ id: 'Q-OLD-OP', type: 'quote_document', approved: true, url: 'https://example.invalid/old-opp.pdf', customer_id: ct.jid, opportunity_id: 'OLD-OP', quote_reference: 'CURRENT-Q', version: 'v2' }]);
  const d = mkFree(ct, '', [{ id: 'Q-OLD-OP', url: 'https://example.invalid/old-opp.pdf' }]); store.updateDraft('default', d.id, { mark_paired: true });
  const rv = brain.reviewDraftForSend('default', d.id); const before = outboxCount(); let err = ''; try { brain.sendViaSimulator('default', { draftId: d.id, idempotencyKey: 'r4-noopp-' + ct.jid }); } catch (e) { err = e.message; }
  return { expected: '未选商机的私人报价附件被拒绝并提示人工选择', observed: { review_ok: rv.ok, errors: rv.errors, send_error: err, outbox_delta: outboxCount() - before }, status: !rv.ok && /商机|人工选择/.test(rv.errors.join(' ')) && outboxCount() - before === 0 ? 'pass' : 'fail' };
});

await test('08_FREE_PUBLIC_IMAGE_AND_CATALOG_STILL_WORK', () => {
  const ct = contact(); quoteSettings(ct, []);
  const d1 = mkFree(ct, '', [{ id: 'PUBLIC', url: 'https://example.invalid/public.jpg' }]); store.updateDraft('default', d1.id, { mark_paired: true }); const rv1 = brain.reviewDraftForSend('default', d1.id);
  let ok1 = false; try { ok1 = brain.sendViaSimulator('default', { draftId: d1.id, idempotencyKey: 'r4-pubimg-' + ct.jid }).ok === true; } catch {}
  const d2 = mkFree(ct, '', [{ id: 'catalog', url: 'https://example.invalid/catalog.pdf' }]); store.updateDraft('default', d2.id, { mark_paired: true }); const rv2 = brain.reviewDraftForSend('default', d2.id);
  return { expected: '公共产品图与目录继续可用', observed: { public_image_review_ok: rv1.ok, public_image_sent: ok1, catalog_review_ok: rv2.ok, catalog_errors: rv2.errors }, status: rv1.ok && ok1 && rv2.ok ? 'pass' : 'fail' };
});

await test('09_CARD_CURRENT_QUOTE_SEND_AND_OLD_VERSION_REJECT', () => {
  const ct = contact(); quoteSettings(ct, [{ id: 'CCURRENT', type: 'quote_document', approved: true, url: 'https://example.invalid/card-current.pdf', customer_id: ct.jid, opportunity_id: 'OP', quote_reference: 'CURRENT-Q', version: 'v2' }]); quoteEv(ct, 'OP', 'CURRENT-Q', 'v2');
  const out1 = brain.createDraftFromCard('default', { card_id: 'G106-C', customer_id: ct.jid, opportunity_id: 'OP', turns: [], evidence: store.evidenceMap('default', ct.jid, 'OP'), contact: ct, channel_account_id: 'sim' });
  const rv1 = brain.reviewDraftForSend('default', out1.draft.id); let ok1 = false; try { ok1 = brain.sendViaSimulator('default', { draftId: out1.draft.id, idempotencyKey: 'r4-cardcur-' + ct.jid }).ok === true; } catch {}
  const ct2 = contact(); quoteSettings(ct2, [{ id: 'COLD', type: 'quote_document', approved: true, url: 'https://example.invalid/card-old.pdf', customer_id: ct2.jid, opportunity_id: 'OP', quote_reference: 'OLD-Q', version: 'v1' }]); quoteEv(ct2, 'OP', 'CURRENT-Q', 'v2');
  let cardOld = { review_ok: false, errors: ['未生成'] };
  try { const out2 = brain.createDraftFromCard('default', { card_id: 'G106-C', customer_id: ct2.jid, opportunity_id: 'OP', turns: [], evidence: store.evidenceMap('default', ct2.jid, 'OP'), contact: ct2, channel_account_id: 'sim' }); const rv2 = brain.reviewDraftForSend('default', out2.draft.id); cardOld = { review_ok: rv2.ok, errors: rv2.errors }; } catch (e) { cardOld = { create_blocked: true, error: e.message }; }
  return { expected: '卡片稿当前报价可发送，旧版本报价被卡片稿统一范围校验拒绝', observed: { current_review_ok: rv1.ok, current_sent: ok1, old_card: cardOld }, status: rv1.ok && ok1 && cardOld.review_ok === false ? 'pass' : 'fail' };
});

const pass = results.filter((x) => x.status === 'pass').length, fail = results.length - pass;
const report = { at: new Date().toISOString(), db_path: tmp, total: results.length, pass, fail, status: fail === 0 ? 'pass' : 'fail', model_calls: modelCalls, network_calls: networkCalls, results };
fs.writeFileSync(path.join(out, 'tests', 'round4-fixes.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ total: report.total, pass, fail, status: report.status, network_calls: networkCalls }, null, 2));
for (const r of results.filter((x) => x.status !== 'pass')) console.log('FAIL', JSON.stringify(r));
db.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(0);