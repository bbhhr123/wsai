// 回复库 HTTP 路由：权限、工作空间范围、上下文读取与模拟发送均在此收口。
import crypto from 'node:crypto';
import { db, roleCan, getContact, updateContact, registerInboundHook } from './db.js';
import * as store from './replystore.js';
import * as brain from './replybrain.js';

const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const COMMERCIAL_EVIDENCE_RE = /^(order\.|quote\.|policy\.|payment\.|calc\.|company\.|authorization\.|contract\.|compliance\.|discount\.|price\.|leadtime\.|lead_time\.|case\.|claim\.|shipment\.|logistics\.|certification\.|cert\.|approval\.|stock\.|inventory\.)/i;

async function readBody(c) { try { const b = await c.req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; } }

export function mountReplyLibrary(app, deps = {}) {
  const curUser = deps.curUser;
  const ctxOf = (c) => {
    const u = curUser(c);
    if (!u) return null;
    let ws = u.workspace_id || 'default';
    if (u.role === 'owner') {
      const q = c.req.query('workspace') || '';
      if (q) ws = q;
    }
    return { u, ws };
  };
  const isManager = (u) => ['owner', 'admin'].includes(String(u?.role || ''));
  const canRead = (u) => isManager(u) || roleCan(u.role, 'chat.view');
  const canManage = (u) => isManager(u);
  const canSend = (u) => ['owner', 'admin', 'sales', 'support'].includes(String(u?.role || '')) && (isManager(u) || roleCan(u.role, 'chat'));
  const canExport = (u) => isManager(u) || roleCan(u.role, 'data.export');
  const deny = (c, code, msg) => c.json({ error: msg || '没有权限' }, code);
  const guardContact = (c, jid) => {
    const ct = getContact(String(jid || ''));
    if (!ct) return { error: c.json({ error: '联系人不存在或不在你的客户范围内' }, 404) };
    if (deps.contactInScope && !deps.contactInScope(c, ct)) return { error: c.json({ error: '联系人不存在或不在你的客户范围内' }, 404) };
    return { contact: ct, ws: ct.workspace_id || ctxOf(c)?.ws || 'default' };
  };
  const isAllowedContact = (c, jid) => {
    const ct = getContact(String(jid || ''));
    if (!ct) return false;
    if (deps.contactInScope && !deps.contactInScope(c, ct)) return false;
    return true;
  };
  const turnsOf = (jid, limit = 50000) => db.prepare('SELECT id,jid,dir,sender,type,text,translated,ts,wa_ts,deleted FROM messages WHERE jid=? ORDER BY ts DESC, rowid DESC LIMIT ?').all(jid, Math.max(1, Math.min(50000, limit))).reverse().filter((m) => !m.deleted);

  function pauseContact(ws, jid, reason = 'human_takeover', opts = {}) {
    const ct = getContact(jid);
    if (!ct) return null;
    // 不覆盖客户明确停联保护
    if (Number(ct.ai_followup_hold) === 1 && ct.ai_followup_hold_reason === 'customer_stop') return ct;
    const patch = { ai_followup_hold: 1, ai_followup_hold_ts: now(), ai_followup_hold_reason: reason, needs_human: 1 };
    if (opts.autoReplyOff !== false) patch.status = 'human';
    if (opts.followupOff !== false) patch.ai_followup_on = 0;
    try { updateContact(jid, patch); } catch {}
    if (deps.onPauseContact) { try { deps.onPauseContact(jid, reason, opts); } catch {} }
    return getContact(jid);
  }
  function resumeContact(ws, jid, actor = 0, patchedHold = true) {
    if (patchedHold) {
      try { db.prepare("UPDATE contacts SET ai_followup_hold=0, ai_followup_hold_ts=0, ai_followup_hold_reason='', ai_followup_on=1, needs_human=0 WHERE jid=?").run(jid); } catch {}
    } else {
      try { db.prepare("UPDATE contacts SET ai_followup_on=1 WHERE jid=?").run(jid); } catch {}
    }
    if (deps.onResumeContact) { try { deps.onResumeContact(jid); } catch {} }
    store.addAudit(ws, actor, 'reply.customer.resume_followup', jid, { confirm: true, hold_cleared: patchedHold });
  }

  // ---------- 入站硬信号即时处理（停联 / 非英语 / 真人 / 投诉付款风险分开处理） ----------
  async function applyStopEffects(ws, cid, opp, actor = 0, reason = '客户明确要求停止联系', extra = {}) {
    store.upsertEvidence(ws, cid, opp || '', [
      { field_key: 'contact.explicit_stop', value: 'true', state: 'true', source_type: 'inbound', trusted: 1 },
      { field_key: 'contact.followup_allowed', value: 'false', state: 'false', source_type: 'inbound', trusted: 1 },
    ], actor);
    const canceledOutbox = store.cancelOutboxForCustomer(ws, cid, 'contact_stopped');
    let canceledAi = 0;
    if (deps.onStopContact) { try { const r = await deps.onStopContact(cid, 'customer_explicit_stop'); canceledAi = Number(r?.canceled || 0); } catch {} }
    try { db.prepare("UPDATE contacts SET ai_followup_on=0, ai_followup_hold=1, ai_followup_hold_ts=?, ai_followup_hold_reason='customer_stop', status='human', needs_human=1 WHERE jid=?").run(now(), String(cid)); } catch {}
    const task = store.createTask(ws, { customer_id: cid, opportunity_id: opp || '', type: 'stop_followup', reason: reason + '：系统已立即阻断外发、取消待发队列并停止沉默跟进', evidence: { canceled_outbox: canceledOutbox, canceled_ai: canceledAi, auto: true, source: extra.source || 'manual', message_id: extra.message_id || '' }, pause_auto_reply: 1, pause_followup: 1 }, actor);
    store.setCustomerState(ws, cid, { last_event: 'customer_stop', last_event_ts: Number(extra.ts || now()) });
    store.addAudit(ws, actor, 'reply.customer.stop_followup.auto', cid, { canceled_outbox: canceledOutbox, canceled_ai: canceledAi, source: extra.source || 'manual' });
    return { canceled_outbox: canceledOutbox, canceled_ai: canceledAi, task };
  }
  async function applyAuxEffects(ws, cid, opp, type, reason, holdReason, actor = 0, extra = {}) {
    const ct = getContact(cid);
    if (ct && Number(ct.ai_followup_hold) === 1 && ct.ai_followup_hold_reason === 'customer_stop') return { skipped: true, protected: 'customer_stop' };
    const canceledOutbox = store.cancelOutboxForCustomer(ws, cid, holdReason);
    if (type === 'language_review') {
      store.upsertEvidence(ws, cid, opp || '', [{ field_key: 'customer.non_english_requested', value: 'true', state: 'true', source_type: 'inbound', trusted: 1 }, ...(extra.language ? [{ field_key: 'customer.requested_language', value: extra.language, state: 'true', source_type: 'inbound', trusted: 1 }] : [])], actor);
    }
    const task = store.createTask(ws, { customer_id: cid, opportunity_id: opp || '', type: type === 'language_review' ? 'human_request' : type, reason, evidence: { auto: true, source: extra.source || 'inbound', message_id: extra.message_id || '', hold_reason: holdReason }, pause_auto_reply: 1, pause_followup: 1 }, actor);
    pauseContact(ws, cid, holdReason, { autoReplyOff: true, followupOff: true });
    store.setCustomerState(ws, cid, { last_event: holdReason, last_event_ts: Number(extra.ts || now()), ...(extra.language ? { language: extra.language } : {}) });
    store.addAudit(ws, actor, 'reply.customer.' + holdReason, cid, { canceled_outbox: canceledOutbox, message_id: extra.message_id || '', auto: true });
    return { requires_human: true, task_id: task.id, canceled_outbox: canceledOutbox };
  }

  // 入站钩子：新消息到达立即执行，不依赖有人点击推荐
  registerInboundHook((m) => {
    const text = String(m.text || '');
    if (!text) return;
    const ct = getContact(m.jid); if (!ct) return;
    const ws = ct.workspace_id || 'default'; const jid = ct.jid;
    const risks = brain.detectRisks(text);
    const ts = Number(m.ts || now()); const state = store.getCustomerState(ws, jid);
    if (ts && Number(state.last_event_ts || 0) >= ts && state.last_event_ts > 0) return;
    if (risks.explicit_stop) {
      if (Number(state.resume_after_ts || 0) >= ts) return; // 恢复前的历史停联消息不得再次触发
      applyStopEffects(ws, jid, '', 0, '客户消息要求停止联系', { source: 'inbound', message_id: m.id, ts });
      return;
    }
    if (risks.non_english_requested) {
      const lm = /\b(arabic|spanish|french|russian|portuguese|urdu)\b|阿拉伯语/i.exec(text);
      const language = lm ? (/arabic|阿拉伯/i.test(lm[0]) ? 'ar' : String(lm[0]).toLowerCase()) : '';
      applyAuxEffects(ws, jid, '', 'language_review', '客户明确要求非英语沟通：英文外发阻断，转语言审核', 'language_override', 0, { source: 'inbound', message_id: m.id, ts, language });
      return;
    }
    if (risks.complaint_or_payment_risk) {
      applyAuxEffects(ws, jid, '', 'exception', '检测到投诉/付款风险信号：已暂停自动流程等待人工核实', 'payment_or_complaint_risk', 0, { source: 'inbound', message_id: m.id, ts });
      return;
    }
    if (risks.human_requested) {
      applyAuxEffects(ws, jid, '', 'human_request', '客户明确要求真人：已暂停自动接待与沉默跟进', 'human_takeover', 0, { source: 'inbound', message_id: m.id, ts });
    }
  });

  // 推荐路径的兜底（消息若绕过 addMessage 直接入库，下一次推荐也能补齐硬信号；已处理则不重复副作用）
  async function applyHardSignals(ws, cid, opp, res, actor = 0) {
    if (!res || res.hard_signals) return res;
    const risks = res.context?.risks || {}; const applied = {};
    const ct = getContact(cid);
    if (res.block_reason === 'customer_explicit_stop' || risks.explicit_stop || (res.context?.true_conditions || []).includes('contact.explicit_stop')) {
      const already = ct && Number(ct.ai_followup_hold) === 1 && ct.ai_followup_hold_reason === 'customer_stop';
      if (!already) {
        const x = await applyStopEffects(ws, cid, opp, actor, '客户明确要求停止联系', { source: 'recommend_fallback' });
        Object.assign(applied, { stopped: true, canceled_outbox: x.canceled_outbox, canceled_ai: x.canceled_ai, task_id: x.task.id });
      } else {
        const task = store.createTask(ws, { customer_id: cid, opportunity_id: opp, type: 'stop_followup', reason: '客户明确要求停止联系：系统已立即阻断外发、取消待发队列并停止沉默跟进', evidence: { auto: true }, pause_auto_reply: 1, pause_followup: 1 }, actor);
        Object.assign(applied, { stopped: true, task_id: task.id });
      }
    } else if (risks.human_requested || risks.complaint_or_payment_risk || res.block_reason === 'customer_non_english_requested') {
      const isLang = res.block_reason === 'customer_non_english_requested' || risks.non_english_requested;
      const isRisk = risks.complaint_or_payment_risk;
      const type = isLang ? 'language_review' : isRisk ? 'exception' : 'human_request';
      const reason = isLang ? '客户明确要求非英语：英文外发阻断，需人工确认目标语言' : risks.human_requested ? '客户明确要求真人：已暂停自动接待与沉默跟进' : '检测到投诉/付款风险信号：已暂停自动流程等待人工核实';
      const hold = isLang ? 'language_override' : isRisk ? 'payment_or_complaint_risk' : 'human_takeover';
      const alreadyHold = ct && Number(ct.ai_followup_hold) === 1 && ct.ai_followup_hold_reason === hold;
      const existingEv = isLang && store.evidenceMap(ws, cid, opp)['customer.non_english_requested']?.state === 'true';
      if (!alreadyHold || (isLang && !existingEv)) {
        const x = await applyAuxEffects(ws, cid, opp, type, reason, hold, actor, { source: 'recommend_fallback', language: res.context?.values?.['customer.requested_language'] || '' });
        Object.assign(applied, { requires_human: true, ...x });
      } else {
        const task = store.createTask(ws, { customer_id: cid, opportunity_id: opp, type: type === 'language_review' ? 'human_request' : type, reason, evidence: { risks, auto: true }, pause_auto_reply: 1, pause_followup: 1 }, actor);
        Object.assign(applied, { requires_human: true, task_id: task.id });
      }
    }
    res.hard_signals = applied;
    return res;
  }

  // ---------- bootstrap / cards ----------
  app.get('/api/reply-library/bootstrap', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401);
    if (!canRead(x.u)) return deny(c, 403);
    store.ensureSettings(x.ws);
    const meta = store.getReplyMeta();
    const scenes = db.prepare('SELECT * FROM reply_scenes ORDER BY stage_id, id').all().map((s) => ({ ...s, keywords: JSON.parse(s.keywords || '[]'), source_refs: JSON.parse(s.source_refs || '[]') }));
    return c.json({
      ok: true, workspace_id: x.ws, user: { id: x.u.id, role: x.u.role, display_name: x.u.display_name || x.u.username },
      stats: store.replyStats(x.ws), stages: meta.stages, scenes, guards: meta.guards, variables: meta.variables, aliases: meta.aliases, gates: meta.gates,
      settings: store.getSettings(x.ws), ...store.getFavoritesAndRecent(x.ws, x.u.id), permissions: { manage: canManage(x.u), send: canSend(x.u), settings: canManage(x.u), export: canExport(x.u) },
    });
  });

  app.get('/api/reply-library/cards', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const r = store.searchCards(x.ws, Object.fromEntries(new URL(c.req.url).searchParams), x.u.id);
    const cid = c.req.query('customer_id') || '';
    if (cid) {
      const g = guardContact(c, cid); if (g.error) return g.error;
      const opp = c.req.query('opportunity_id') || '';
      const idx = brain.getCardIndex(x.ws);
      const ctx = brain.deriveContext({ turns: turnsOf(cid, 50000), evidence: store.evidenceMap(x.ws, cid, opp), contact: g.contact, customerState: store.getCustomerState(x.ws, cid), opportunity_id: opp || '' });
      r.items = r.items.map((it) => { const ev = brain.evaluateCard(it, ctx, idx); return { ...it, eligible: ev.eligible, outbound_allowed: it.status === 'active' && ev.eligible && !!it.sendable && !it.action_type, disabled_reasons: ev.reasons, missing_guards: ev.missingGuards, missing_vars: ev.missingVars }; });
    }
    return c.json(r);
  });

  app.get('/api/reply-library/cards/:id', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const card = store.getCard(x.ws, c.req.param('id'));
    if (!card || card.deleted_at) return deny(c, 404, '卡片不存在');
    const fav = !!db.prepare('SELECT 1 FROM reply_favorites WHERE workspace_id=? AND operator_id=? AND card_id=?').get(x.ws, x.u.id, card.id);
    return c.json({ ...card, favorite: fav, history: store.listHistory(x.ws, card.id, 20) });
  });

  app.post('/api/reply-library/cards', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以新增回复卡');
    try { const row = store.createCard(x.ws, await readBody(c), x.u.id); return c.json({ ok: true, card: row }); }
    catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/cards/bulk-approve-ordinary', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!isManager(x.u)) return deny(c, 403, '仅主管可以审核公共话术');
    const b = await readBody(c);
    try { const r = store.approveOrdinaryCards(x.ws, b.ids || [], x.u.id); store.addAudit(x.ws, x.u.id, 'reply.cards.bulk_approve_ordinary.ui', 'cards', { count: r.count }); return c.json(r); }
    catch (e) { return c.json({ error: e.message, rejected: e.rejected || [] }, e.status || 400); }
  });

  app.patch('/api/reply-library/cards/:id', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以修改回复卡');
    const body = await readBody(c); const ifm = c.req.header('if-match') || '';
    try { const row = store.updateCard(x.ws, c.req.param('id'), body, x.u.id, ifm || body.revision || 0); return c.json({ ok: true, card: row }); }
    catch (e) { return c.json({ error: e.message, current: e.current }, e.status || 400); }
  });

  app.delete('/api/reply-library/cards/:id', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以删除回复卡');
    try { return c.json(store.deleteCard(x.ws, c.req.param('id'), x.u.id, c.req.header('if-match') || 0)); }
    catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/cards/:id/restore', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    try { return c.json({ ok: true, card: store.restoreCard(x.ws, c.req.param('id'), x.u.id) }); } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/cards/:id/duplicate', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    try { return c.json({ ok: true, card: store.duplicateCard(x.ws, c.req.param('id'), x.u.id) }); } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/cards/:id/favorite', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const b = await readBody(c);
    try { return c.json(store.toggleFavorite(x.ws, x.u.id, c.req.param('id'), b.favorite)); } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/cards/:id/recent', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    try { return c.json(store.markRecent(x.ws, x.u.id, c.req.param('id'))); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  app.get('/api/reply-library/cards/:id/history', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    if (!store.getCard(x.ws, c.req.param('id'))) return deny(c, 404, '卡片不存在');
    return c.json({ items: store.listHistory(x.ws, c.req.param('id'), c.req.query('limit') || 50) });
  });
  app.post('/api/reply-library/cards/:id/history/:hid/restore', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    try { return c.json({ ok: true, card: store.restoreVersion(x.ws, c.req.param('id'), c.req.param('hid'), x.u.id) }); } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  // ---------- import / export ----------
  app.get('/api/reply-library/export', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canExport(x.u)) return deny(c, 403, '没有导出权限');
    const fmt = c.req.query('format') === 'json' ? 'json' : 'csv';
    const out = store.exportCards(x.ws, { format: fmt, scope: c.req.query('scope') || '', stage: c.req.query('stage') || '', status: c.req.query('status') || '' });
    store.addAudit(x.ws, x.u.id, 'reply.export', fmt, { scope: c.req.query('scope') || '' });
    const fn = `reply-library-${x.ws}-${new Date().toISOString().slice(0, 10)}.${out.ext}`;
    return new Response(out.body, { headers: { 'Content-Type': out.mime, 'Content-Disposition': `attachment; filename="${fn}"`, 'Cache-Control': 'no-store' } });
  });

  app.post('/api/reply-library/import/preview', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以导入');
    const b = await readBody(c);
    try { const r = store.previewImport(x.ws, { sourceDir: b.source_dir || '', actor: x.u.id }); return c.json(r.ok ? r : { ...r }, r.ok ? 200 : 400); } catch (e) { return c.json({ error: e.message }, 400); }
  });
  app.post('/api/reply-library/import/commit', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    const b = await readBody(c);
    try { return c.json(store.commitImport(x.ws, { importId: b.import_id || b.importId || '', sourceDir: b.source_dir || '', actor: x.u.id })); } catch (e) { return c.json({ error: e.message, code: e.code || '' }, e.status || 400); }
  });
  app.post('/api/reply-library/import/:id/rollback', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    try { return c.json(store.rollbackImport(x.ws, c.req.param('id'), x.u.id)); } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });
  app.post('/api/reply-library/seed', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    try { return c.json({ ok: true, ...store.seedReplyIfEmpty(x.ws, x.u.id) }); } catch (e) { return c.json({ error: e.message }, 400); }
  });

  // ---------- settings ----------
  app.get('/api/reply-library/settings', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    return c.json({ settings: store.getSettings(x.ws), can_edit: canManage(x.u) });
  });
  app.patch('/api/reply-library/settings', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以修改经营设置');
    const b = await readBody(c);
    try { const next = store.patchSettings(x.ws, b.patch || {}, { approve: b.approve || [], actor: x.u.id }); return c.json({ ok: true, settings: next }); }
    catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  // ---------- evidence / context / recommend ----------
  app.get('/api/reply-library/evidence', (c) => {
    const x = ctxOf(c); const cid = c.req.query('customer_id') || ''; if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const g = guardContact(c, cid); if (g.error) return g.error;
    return c.json({ items: store.listEvidence(g.ws, cid, c.req.query('opportunity_id') || '') });
  });
  app.post('/api/reply-library/evidence', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401);
    if (!canSend(x.u) && !canManage(x.u)) return deny(c, 403, '只读账号不能写入客户上下文');
    const b = await readBody(c);
    const g = guardContact(c, b.customer_id); if (g.error) return g.error;
    const items = Array.isArray(b.items) ? b.items : (b.field_key ? [b] : []);
    const keys = items.map((i) => String(i.field_key || i.key || ''));
    if (keys.some((k) => !k)) return deny(c, 400, '缺少 field_key');
    // 商务承诺/价格/政策/授权类证据只能由主管明确写入并标记可信来源；销售只能记录普通事实
    if (!canManage(x.u)) {
      // 销售可记录客户原话/普通需求/操作员备注；已核实产品事实与商务承诺只能由主管按批准来源写入
      const blocked = keys.filter((k) => COMMERCIAL_EVIDENCE_RE.test(k) || /^fact\./i.test(k) || /_verified$/i.test(k) || /^product\./i.test(k));
      if (blocked.length) return deny(c, 403, `销售角色不能写入已核实产品事实或商务承诺/价格/政策类证据（${blocked.join('、')}），只能记录客户原话/需求备注，请由主管按批准来源核实`);
    }
    const COMMERCIAL_NON_INHERIT_RE = /^(order\.|quote\.|selection\.|payment\.|calc\.|price\.|discount\.|policy\.|authorization\.|contract\.|compliance\.|company\.|leadtime\.|lead_time\.)/i;
    const nonOpp = keys.filter((k) => !store.isCustomerInheritableField(k) && COMMERCIAL_NON_INHERIT_RE.test(k) && !b.opportunity_id);
    if (nonOpp.length) return deny(c, 400, `订单量/报价/价格类证据必须绑定具体商机（opportunity_id），不能作为客户级字段继承：${nonOpp.join('、')}`);
    const clean = items.map((it) => ({ ...it, state: ['true', 'false', 'unknown'].includes(it.state) ? it.state : (it.value === null || it.value === undefined || it.value === '' ? 'unknown' : 'true'), source_type: canManage(x.u) ? 'manager_approved' : 'operator', trusted: canManage(x.u) ? 1 : 0 }));
    const list = store.upsertEvidence(g.ws, b.customer_id, b.opportunity_id || '', clean, x.u.id);
    store.addAudit(g.ws, x.u.id, 'reply.evidence.update', b.customer_id, { keys, opportunity_id: b.opportunity_id || '', role: x.u.role });
    return c.json({ ok: true, items: list });
  });

  app.get('/api/reply-library/context/:jid', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const g = guardContact(c, c.req.param('jid')); if (g.error) return g.error;
    const opp = c.req.query('opportunity_id') || '';
    const ev = store.evidenceMap(g.ws, g.contact.jid, opp);
    const turns = turnsOf(g.contact.jid, 50000);
    const state = store.getCustomerState(g.ws, g.contact.jid);
    const ctx = brain.deriveContext({ turns, evidence: ev, contact: g.contact, customerState: state, opportunity_id: opp });
    return c.json({
      customer_id: g.contact.jid, contact: { jid: g.contact.jid, name: g.contact.name || '', phone: g.contact.phone || '', status: g.contact.status, ai_followup_on: g.contact.ai_followup_on, ai_followup_hold: g.contact.ai_followup_hold, ai_followup_hold_reason: g.contact.ai_followup_hold_reason, needs_human: g.contact.needs_human },
      turns: turns.map((t) => ({ id: t.id, jid: t.jid, dir: t.dir, sender: t.sender, type: t.type, text: t.text, translated: t.translated, ts: t.ts, wa_ts: t.wa_ts })),
      evidence: Object.values(ev),
      derived: { values: ctx.values, true_conditions: [...ctx.condsTrue], false_conditions: [...ctx.condsFalse], sources: ctx.sources, risks: ctx.risks, message_watermark: ctx.message_watermark, qty_events: ctx.qty_events },
      tasks: store.listTasks(g.ws, { customerId: g.contact.jid }).filter((t) => t.status !== 'resolved'),
    });
  });

  app.post('/api/reply-library/recommend', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const b = await readBody(c);
    const cid = String(b.customer_id || ''); if (!cid) return c.json({ error: '缺少 customer_id' }, 400);
    const g = guardContact(c, cid); if (g.error) return g.error;
    const ws = g.ws; const opp = String(b.opportunity_id || ''); const mode = b.mode === 'model' ? 'model' : 'local';
    // v2.1：人工快捷回复只允许纯本地推荐；不接模型、不自动回退，推荐与搜索 0 Token
    if (mode === 'model') return c.json({ error: '当前为人工快捷回复模式，推荐仅使用本地规则与 BM25，不调用任何模型', code: 'MODEL_DISABLED' }, 400);
    const requestId = String(b.request_id || ('rec_' + crypto.randomUUID().slice(0, 12)));
    const settings = store.getSettings(ws);
    const allTurns = turnsOf(cid, 5000);
    let turns = allTurns;
    if (Array.isArray(b.message_ids) && b.message_ids.length) {
      const want = new Set(b.message_ids.map(String));
      turns = allTurns.filter((t) => want.has(String(t.id)));
      if (!turns.length) return c.json({ error: '指定的上下文消息不存在' }, 400);
    }
    if (typeof b.manual_note === 'string' && b.manual_note.trim()) turns = [...turns, { id: 'manual_note', dir: 'in', sender: 'customer', text: b.manual_note.trim().slice(0, 2000), ts: now() }];
    const ev = store.evidenceMap(ws, cid, opp);
    const channel = String(b.channel_account_id || 'sim');
    const scopeKey = `${ws}|${x.u.id}|${x.u.role}|${g.contact.workspace_id || ws}`;
    const turnFacts = turns.map((t) => ({ id: t.id, dir: t.dir, sender: t.sender, text: t.text, ts: t.ts, deleted: t.deleted || 0 }));
    const facts = { customer_id: cid, opportunity_id: opp, channel_account_id: channel, turns: turnFacts, evidence: ev, contact: g.contact, policy_version: settings.policy_version, request_id: requestId, limit: 3, scope_key: scopeKey };
    const beforeHash = brain.recommendationContextHash(ws, facts);
    const cached = store.getRecommendation(ws, requestId);
    if (cached && (cached.customer_id !== cid || String(cached.opportunity_id || '') !== opp || String(cached.channel_account_id || '') !== channel)) {
      return c.json({ error: 'request_id 已被其他客户/商机/账号使用，拒绝复用他人缓存', code: 'REQUEST_ID_CONFLICT' }, 409);
    }
    const modelKey = ws + '|' + cid;
    if (mode === 'local') {
      if (cached && cached.result && cached.model_id === brain.MODEL_ID && cached.expires_at > now() && cached.context_hash === beforeHash && !b.force) return c.json({ ...cached.result, cached: true });
      const res = brain.recommendLocal(ws, facts);
      // 推荐仅做计算、缓存与审计，不在推荐路径修改客户/任务/草稿/outbox；停联等硬信号由入站钩子幂等处理
      res.cached = false; res.context_changed = !!(cached && cached.result);
      res.context_hash = beforeHash;
      store.saveRecommendation(ws, { request_id: requestId, workspace_id: ws, customer_id: cid, opportunity_id: opp, channel_account_id: channel, context_hash: beforeHash, policy_version: settings.policy_version, result: res, model_id: brain.MODEL_ID, usage: { provider: 'local', cost: 0 }, expires_at: now() + (Number(settings.costs?.cache_ttl_seconds || 300) * 1000), created_at: now() });
      return c.json(res);
    }
    if (inflightModel.has(modelKey)) return c.json({ error: '该客户已有模型请求进行中，请稍候', busy: true }, 409);
    inflightModel.add(modelKey);
    try {
      if (cached && cached.result && cached.model_id === brain.SIM_MODEL_ID && cached.expires_at > now() && cached.context_hash === beforeHash && !b.force) return c.json({ ...cached.result, cached: true });
      const delay = Math.max(0, Math.min(5000, Number(process.env.REPLY_SIM_MODEL_DELAY_MS || 0) || 0));
      if (delay) await sleep(delay);
      // 模型/模拟器返回后必须重新从数据库读取最新消息、证据、设置、卡片与联系人状态
      const freshContact = getContact(cid) || g.contact;
      const freshEv = store.evidenceMap(ws, cid, opp);
      const freshSettings = store.getSettings(ws);
      const freshAll = turnsOf(cid, 5000);
      let freshTurns = freshAll;
      if (Array.isArray(b.message_ids) && b.message_ids.length) { const want = new Set(b.message_ids.map(String)); freshTurns = freshAll.filter((t) => want.has(String(t.id))); }
      if (typeof b.manual_note === 'string' && b.manual_note.trim()) freshTurns = [...freshTurns, { id: 'manual_note', dir: 'in', sender: 'customer', text: b.manual_note.trim().slice(0, 2000), ts: now() }];
      const freshFacts = { ...facts, turns: freshTurns.map((t) => ({ id: t.id, dir: t.dir, sender: t.sender, text: t.text, ts: t.ts, deleted: t.deleted || 0 })), evidence: freshEv, contact: freshContact, policy_version: freshSettings.policy_version };
      const afterHash = brain.recommendationContextHash(ws, freshFacts);
      if (afterHash !== beforeHash) return c.json({ error: '上下文在生成期间发生变化（新消息/证据/设置/卡片/联系人状态已变），本次结果已丢弃，请重新推荐', context_changed: true, superseded: true }, 409);
      const res = brain.recommendSimModel(ws, freshFacts);
      res.cached = false;
      await applyHardSignals(ws, cid, opp, res, x.u.id);
      res.context_hash = afterHash;
      store.saveRecommendation(ws, { request_id: requestId, workspace_id: ws, customer_id: cid, opportunity_id: opp, channel_account_id: channel, context_hash: afterHash, policy_version: freshSettings.policy_version, result: res, model_id: brain.SIM_MODEL_ID, usage: { provider: 'simulator', ...res.budget }, expires_at: now() + 1, created_at: now() });
      return c.json(res);
    } finally { inflightModel.delete(modelKey); }
  });

  // ---------- drafts / translate / validate / send ----------
  app.post('/api/reply-library/drafts', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403, '只读账号不能创建回复草稿');
    const b = await readBody(c); const cid = String(b.customer_id || ''); if (!cid) return c.json({ error: '缺少 customer_id' }, 400);
    const g = guardContact(c, cid); if (g.error) return g.error;
    const ws = g.ws; const settings = store.getSettings(ws);
    const ev = store.evidenceMap(ws, cid, b.opportunity_id || '');
    if (ev['contact.explicit_stop']?.state === 'true' || (Number(g.contact.ai_followup_hold) === 1 && g.contact.ai_followup_hold_reason === 'customer_stop')) return c.json({ error: '客户已明确要求停止联系，禁止生成外发草稿', code: 'CUSTOMER_STOPPED' }, 400);
    const allTurns = turnsOf(cid, 5000);
    const turns = Array.isArray(b.message_ids) && b.message_ids.length ? allTurns.filter((t) => new Set(b.message_ids.map(String)).has(String(t.id))) : allTurns;
    const state = store.getCustomerState(ws, cid);
    try {
      let out;
      if (b.card_id) {
        out = brain.createDraftFromCard(ws, { card_id: b.card_id, customer_id: cid, opportunity_id: b.opportunity_id || '', channel_account_id: b.channel_account_id || 'sim', turns, evidence: ev, contact: g.contact, actor: x.u.id, settings });
        // 仅建草稿/弃稿无接管副作用：不建报价任务、不暂停客户、不改左栏；最终确认发送时才原子创建
        store.markRecent(ws, x.u.id, b.card_id);
        store.addAudit(ws, x.u.id, 'reply.draft.create', out.draft.id, { card_id: b.card_id, customer_id: cid, side_effects: false });
      } else {
        const lang = b.original_language === 'en' ? 'en' : 'zh';
        const zhT = b.zh_text || ''; const enT = b.en_text || '';
        const originalText = lang === 'en' ? enT : zhT;
        const ctx = brain.deriveContext({ turns, evidence: ev, contact: g.contact, customerState: state, opportunity_id: b.opportunity_id || '' });
        const d = store.createDraft(ws, { customer_id: cid, opportunity_id: b.opportunity_id || '', channel_account_id: b.channel_account_id || 'sim', source_card_id: '', original_language: lang, original_text: originalText, original_zh: zhT, original_en: enT, zh_text: zhT, en_text: enT, policy_version: settings.policy_version, message_watermark: turns.length ? String(turns[turns.length - 1].id || turns.length) : '', context_snapshot: { values: ctx.values, true_conditions: [...ctx.condsTrue], false_conditions: [...ctx.condsFalse], message_watermark: ctx.message_watermark, free_draft: true, policy_version: settings.policy_version } }, x.u.id);
        if (b.mark_paired) store.updateDraft(ws, d.id, { mark_paired: true }, x.u.id);
        const cur = store.getDraft(ws, d.id);
        out = { draft: withConfirm(cur, cur), validation: brain.validateBilingual(cur, { settings }) };
        store.addAudit(ws, x.u.id, 'reply.draft.create.custom', d.id, { customer_id: cid, original_language: lang });
      }
      return c.json({ ok: true, draft: withConfirm(out.draft, out.draft), validation: out.validation });
    } catch (e) { return c.json({ error: e.message, reasons: e.reasons, code: e.code || '' }, e.status || 400); }
  });

  const draftInScope = (c, x, id) => {
    const d = store.getDraft(x.ws, id);
    if (!d) return { error: c.json({ error: '草稿不存在' }, 404) };
    const g = guardContact(c, d.customer_id);
    if (g.error) return { error: g.error };
    if (d.channel_account_id && !String(d.channel_account_id).startsWith('sim') && deps.waAccInScope && !deps.waAccInScope(c, d.channel_account_id)) return { error: c.json({ error: '没有权限访问该发送账号的草稿' }, 403) };
    return { draft: d, ws: g.ws };
  };

  app.get('/api/reply-library/drafts/:id', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const r = draftInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    const d = r.draft;
    const card = d.source_card_id ? store.getCard(x.ws, d.source_card_id) : null;
    return c.json({ draft: withConfirm(d, d), validation: brain.validateBilingual(d, { card: card || undefined, settings: store.getSettings(x.ws) }) });
  });

  app.patch('/api/reply-library/drafts/:id', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403, '只读账号不能编辑草稿');
    const b = await readBody(c);
    try {
      const r = draftInScope(c, x, c.req.param('id')); if (r.error) return r.error;
      const cur = r.draft;
      // 审批/配对/确认状态只能由独立的 mark-paired 服务端动作写入，普通 PATCH 一律拒绝
      const forbidden = ['mark_paired', 'sync_status', 'paired_revision', 'risk_ack', 'approved_by', 'confirmed_by'];
      if (forbidden.some((k) => b[k] !== undefined)) return c.json({ error: '普通编辑不能写入配对/审批/确认状态，请使用“确认双语配对”独立动作', code: 'PAIRING_REQUIRES_ENDPOINT' }, 400);
      // 强比较操作者眼前版本：必须携带对应语言的基准修订号/文本；旧字段 zh_revision/en_revision 也必须校验
      const needZh = b.zh_text !== undefined || b.asset_ids !== undefined;
      const needEn = b.en_text !== undefined || b.asset_ids !== undefined;
      if (needZh) {
        if (b.base_zh_revision === undefined && b.zh_revision === undefined) return c.json({ error: '编辑中文草稿必须携带基准修订号（base_zh_revision 或 zh_revision）', code: 'VERSION_REQUIRED' }, 400);
        const rv = Number(b.base_zh_revision !== undefined ? b.base_zh_revision : b.zh_revision);
        if (!Number.isFinite(rv) || rv !== Number(cur.zh_revision)) return c.json({ error: '中文草稿已被其他人或另一窗口修改，请刷新后再编辑', code: 'STALE_DRAFT', draft: withConfirm(cur, cur) }, 409);
        if (b.base_zh_text !== undefined && String(b.base_zh_text) !== String(cur.zh_text)) return c.json({ error: '中文草稿内容已在服务器变化，请刷新后再编辑', code: 'STALE_DRAFT', draft: withConfirm(cur, cur) }, 409);
      }
      if (needEn) {
        if (b.base_en_revision === undefined && b.en_revision === undefined) return c.json({ error: '编辑英文草稿必须携带基准修订号（base_en_revision 或 en_revision）', code: 'VERSION_REQUIRED' }, 400);
        const rv = Number(b.base_en_revision !== undefined ? b.base_en_revision : b.en_revision);
        if (!Number.isFinite(rv) || rv !== Number(cur.en_revision)) return c.json({ error: '英文草稿已被其他人或另一窗口修改，请刷新后再编辑', code: 'STALE_DRAFT', draft: withConfirm(cur, cur) }, 409);
        if (b.base_en_text !== undefined && String(b.base_en_text) !== String(cur.en_text)) return c.json({ error: '英文草稿内容已在服务器变化，请刷新后再编辑', code: 'STALE_DRAFT', draft: withConfirm(cur, cur) }, 409);
      }
      const patch = {};
      for (const k of ['zh_text', 'en_text', 'asset_ids']) if (b[k] !== undefined) patch[k] = b[k];
      const d = store.updateDraft(x.ws, cur.id, patch, x.u.id);
      const card = d.source_card_id ? store.getCard(x.ws, d.source_card_id) : null;
      store.addAudit(x.ws, x.u.id, 'reply.draft.update', d.id, { zh_revision: d.zh_revision, en_revision: d.en_revision, sync_status: d.sync_status });
      return c.json({ ok: true, draft: withConfirm(d, d), validation: brain.validateBilingual(d, { card: card || undefined, settings: store.getSettings(x.ws) }) });
    } catch (e) { return c.json({ error: e.message, code: e.code || '' }, e.status || 400); }
  });

  app.post('/api/reply-library/drafts/:id/translate', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c);
    const r = draftInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    const d = r.draft;
    const dir = b.direction || 'zh2en';
    if (!['zh2en', 'en2zh'].includes(dir)) return c.json({ error: 'direction 只能是 zh2en 或 en2zh' }, 400);
    const card = d.source_card_id ? store.getCard(x.ws, d.source_card_id) : null;
    const from = dir === 'zh2en' ? 'zh' : 'en'; const to = dir === 'zh2en' ? 'en' : 'zh';
    const srcText = from === 'zh' ? d.zh_text : d.en_text;
    if (!srcText.trim()) return c.json({ error: '源文案为空' }, 400);
    // 操作者眼前文本/修订与服务器不一致时禁止翻译（必须先保存最新文本）
    if (b.text !== undefined && String(b.text) !== srcText) return c.json({ error: '当前输入框文本尚未保存或已过期，请先保存草稿再翻译', code: 'STALE_DRAFT' }, 409);
    if (b.base_revision !== undefined && Number(b.base_revision) !== Number(from === 'zh' ? d.zh_revision : d.en_revision)) return c.json({ error: '源语言草稿已被修改，请刷新后重试', code: 'STALE_DRAFT' }, 409);
    if (b.base_text !== undefined && String(b.base_text) !== srcText) return c.json({ error: '源语言文本已变化，请刷新后重试', code: 'STALE_DRAFT' }, 409);
    const out = brain.translateSim(srcText, { from, to, card });
    // 只返回候选译文，绝不直接覆盖已存草稿/待审文本；由用户确认后走 PATCH（带基准版本）
    const candidate = {
      text: out.text, from, to, provider: out.provider, exact_card: out.exact_card,
      base_zh_revision: d.zh_revision, base_en_revision: d.en_revision,
      base_zh_text: d.zh_text, base_en_text: d.en_text, source_revision: from === 'zh' ? d.zh_revision : d.en_revision,
      base_revision: from === 'zh' ? d.zh_revision : d.en_revision, target: to,
    };
    store.addAudit(x.ws, x.u.id, 'reply.draft.translate.candidate', d.id, { from, to, provider: out.provider, exact_card: out.exact_card, applied: false });
    return c.json({ ok: true, candidate, applied: false, draft: withConfirm(d, d), provider: out.provider, exact_card: out.exact_card, validation: brain.validateBilingual(d, { card: card || undefined, settings: store.getSettings(x.ws) }) });
  });

  app.post('/api/reply-library/drafts/:id/mark-paired', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const r = draftInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    let d = r.draft;
    const b = await readBody(c);
    // 强比较眼前版本与文本：输入框若有未保存修改/版本不一致，禁止直接配对旧文本
    if (b.zh_revision !== undefined && Number(b.zh_revision) !== Number(d.zh_revision)) return c.json({ error: '草稿已被修改，请先刷新并保存最新文本再配对', code: 'STALE_DRAFT' }, 409);
    if (b.en_revision !== undefined && Number(b.en_revision) !== Number(d.en_revision)) return c.json({ error: '草稿已被修改，请先刷新并保存最新文本再配对', code: 'STALE_DRAFT' }, 409);
    if (b.zh_text !== undefined && String(b.zh_text) !== String(d.zh_text)) return c.json({ error: '中文文本尚未保存，请先保存草稿再配对', code: 'STALE_DRAFT' }, 409);
    if (b.en_text !== undefined && String(b.en_text) !== String(d.en_text)) return c.json({ error: '英文文本尚未保存，请先保存草稿再配对', code: 'STALE_DRAFT' }, 409);
    const card = d.source_card_id ? store.getCard(x.ws, d.source_card_id) : null;
    const v = brain.validateBilingual(d, { card: card || undefined, settings: store.getSettings(x.ws) });
    const hard = (Array.isArray(v.hard_errors) ? v.hard_errors : []).filter((e) => !String(e).includes('配对确认'));
    if (hard.length) return c.json({ error: hard.join('；'), errors: hard, validation: v }, 400);
    const contentHash = sha(`${d.zh_text}\n${d.en_text}`);
    if (v.risk_confirmation_required) {
      if (b.confirm_risks !== true) return c.json({ error: '关键商务信息发生改动，必须由操作员复核确认后才能配对发送', risk_confirmation_required: true, risks: v.risks, validation: v }, 409);
    }
    const ack = v.risks.length ? JSON.stringify({ zh_revision: d.zh_revision, en_revision: d.en_revision, content_hash: contentHash, confirmed_at: now(), confirmed_by: x.u.id, risks: v.risks }) : '';
    const next = store.updateDraft(x.ws, d.id, { mark_paired: true, risk_ack: ack }, x.u.id);
    store.addAudit(x.ws, x.u.id, 'reply.draft.mark_paired', d.id, { zh_revision: next.zh_revision, en_revision: next.en_revision, risks_confirmed: v.risks, risk_ack: !!ack, content_hash: contentHash });
    return c.json({ ok: true, draft: withConfirm(next, next), validation: brain.validateBilingual(next, { card: card || undefined, settings: store.getSettings(x.ws) }) });
  });

  app.post('/api/reply-library/drafts/:id/validate', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const r = draftInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    const d = r.draft;
    const card = d.source_card_id ? store.getCard(x.ws, d.source_card_id) : null;
    const rev = brain.reviewDraftForSend(x.ws, d.id, { actor: x.u.id });
    return c.json({ ok: rev.ok, errors: rev.errors, warnings: rev.warnings, confirm_state: confirmStateOf(d), draft: withConfirm(d, d), validation: brain.validateBilingual(d, { card: card || undefined, settings: store.getSettings(x.ws) }) });
  });

  const confirmStateOf = (d) => sha(JSON.stringify([d.id, d.zh_revision, d.en_revision, d.paired_revision, d.zh_text, d.en_text, d.asset_ids || [], d.message_watermark || '', d.policy_version || 1]));
  const withConfirm = (x, d) => {
    const base = x && x.id === d?.id ? { ...x } : { ...d };
    return base ? { ...base, confirm_state: d ? confirmStateOf(d) : '', asset_hash: d ? sha(JSON.stringify(d.asset_ids || [])) : '' } : { confirm_state: '', asset_hash: '' };
  };
  const draftView = (d) => withConfirm(d, d);
  const sendDraftHandler = async (c, draftIdOverride = '') => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403, '只读账号没有发送权限');
    const b = await readBody(c);
    if (b.mode !== undefined && !['sim', 'simulator'].includes(String(b.mode))) return c.json({ error: '当前仅支持本地模拟发送，已拒绝 real 模式', code: 'REAL_CHANNEL_FORBIDDEN' }, 400);
    if (b.channel_account_id && !/^sim(ulator)?/i.test(String(b.channel_account_id))) return c.json({ error: '当前仅支持本地模拟通道账号，真实通道已拒绝', code: 'REAL_CHANNEL_FORBIDDEN' }, 400);
    const r = draftInScope(c, x, draftIdOverride || b.draft_id || ''); if (r.error) return r.error;
    const d = r.draft;
    // 发送请求必须携带操作者眼前稿件的完整确认字段；缺失字段一律拒绝，不能解释为“确认服务器最新版本”
    const missing = [];
    const numField = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
    if (!numField(b.zh_revision)) missing.push('中文修订号');
    if (!numField(b.en_revision)) missing.push('英文修订号');
    if (!numField(b.paired_revision)) missing.push('配对修订号');
    if (typeof b.zh_text !== 'string') missing.push('中文正文');
    if (typeof b.en_text !== 'string') missing.push('英文正文');
    if (typeof b.asset_hash !== 'string' || !b.asset_hash.trim()) missing.push('素材摘要');
    if (typeof b.confirm_state !== 'string' || !b.confirm_state.trim()) missing.push('确认状态令牌');
    if (typeof b.message_watermark !== 'string') missing.push('消息水位');
    if (missing.length) return c.json({ error: `缺少必要确认字段（${missing.join('、')}）；请刷新草稿重新查看核对后再发送`, code: 'MISSING_CONFIRM_FIELDS', missing }, 400);
    // 强比较操作者眼前版本/文本/素材/消息水位：不一致直接拒绝，服务器绝不替客户端发送旧稿
    const stale = [];
    if (Number(b.zh_revision) !== Number(d.zh_revision)) stale.push('中文修订号');
    if (Number(b.en_revision) !== Number(d.en_revision)) stale.push('英文修订号');
    if (Number(b.paired_revision) !== Number(d.paired_revision)) stale.push('配对修订号');
    if (b.zh_text !== d.zh_text) stale.push('中文文本');
    if (b.en_text !== d.en_text) stale.push('英文文本');
    const serverAssetHash = sha(JSON.stringify(d.asset_ids || []));
    if (String(b.asset_hash) !== serverAssetHash) stale.push('绑定素材');
    if (String(b.message_watermark || '') !== String(d.message_watermark || '')) stale.push('消息水位');
    if (String(b.confirm_state) !== confirmStateOf(d)) stale.push('确认状态令牌');
    if (stale.length) return c.json({ error: `眼前草稿与服务器当前版本不一致（${stale.join('、')}），请刷新后重新审核再发送`, code: 'STALE_DRAFT', draft: withConfirm(d, d) }, 409);
    try {
      const res = brain.sendViaSimulator(x.ws, { draftId: d.id, idempotencyKey: b.idempotency_key || `${d.id}:${d.en_revision}:${d.paired_revision}`, actor: x.u.id, mode: b.mode || '', channel_account_id: b.channel_account_id || '' });
      return c.json(res);
    } catch (e) {
      store.addAudit(x.ws, x.u.id, 'reply.outbox.send.blocked', d.id, { error: e.message, code: e.code || '', errors: e.errors || [] });
      return c.json({ error: e.message, errors: e.errors || [], risks: e.risks || [], code: e.code || '' }, e.status || 400);
    }
  };
  app.post('/api/reply-library/outbox/send', (c) => sendDraftHandler(c));
  app.post('/api/reply-library/drafts/:id/send', (c) => sendDraftHandler(c, c.req.param('id')));

  app.get('/api/reply-library/outbox', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const cid = c.req.query('customer_id') || '';
    if (cid) { const g = guardContact(c, cid); if (g.error) return g.error; }
    let rows = store.listOutbox(x.ws, cid, Number(c.req.query('limit') || 50));
    if (!cid) rows = rows.filter((r) => isAllowedContact(c, r.customer_id));
    return c.json({ items: rows.map((r) => { let payload = {}; try { payload = JSON.parse(r.payload || '{}'); } catch {} return { ...r, payload }; }) });
  });

  // ---------- tasks / stop follow-up / actions ----------
  app.get('/api/reply-library/tasks', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const cid = c.req.query('customer_id') || '';
    if (cid) { const g = guardContact(c, cid); if (g.error) return g.error; }
    let items = store.listTasks(x.ws, { status: c.req.query('status') || '', customerId: cid });
    if (!cid) items = items.filter((t) => isAllowedContact(c, t.customer_id));
    return c.json({ items });
  });

  app.post('/api/reply-library/tasks', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c); const g = guardContact(c, b.customer_id); if (g.error) return g.error;
    const allowed = ['quote', 'human_request', 'payment_check', 'complaint', 'stop_followup', 'review_offer', 'contract', 'after_sales', 'sales', 'exception'];
    const type = allowed.includes(b.type) ? b.type : 'human_request';
    const task = store.createTask(g.ws, { customer_id: b.customer_id, opportunity_id: b.opportunity_id || '', type, reason: b.reason || '', evidence: b.evidence || {}, pause_auto_reply: 1, pause_followup: 1, draft_id: b.draft_id || '' }, x.u.id);
    pauseContact(g.ws, b.customer_id, type === 'quote' ? 'quote_handoff' : 'human_takeover', { autoReplyOff: true, followupOff: true });
    return c.json({ ok: true, task });
  });

  const taskInScope = (c, x, id) => {
    const t = store.getTask(x.ws, id);
    if (!t) return { error: c.json({ error: '待办不存在' }, 404) };
    const g = guardContact(c, t.customer_id);
    if (g.error) return { error: g.error };
    return { task: t, ws: g.ws };
  };

  app.post('/api/reply-library/tasks/:id/acknowledge', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c);
    const r = taskInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    try { const t = store.acknowledgeTask(x.ws, r.task.id, x.u.id, b.assignee || x.u.display_name || x.u.username || ''); store.addAudit(x.ws, x.u.id, 'reply.task.acknowledge', String(t.id), { customer_id: t.customer_id }); return c.json({ ok: true, task: t, still_open: t.status !== 'resolved' }); }
    catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/tasks/:id/resolve', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以确认结案');
    const b = await readBody(c);
    const r = taskInScope(c, x, c.req.param('id')); if (r.error) return r.error;
    try {
      const t = store.resolveTask(x.ws, r.task.id, x.u.id, b.note || '');
      store.addAudit(x.ws, x.u.id, 'reply.task.resolve', String(t.id), { customer_id: t.customer_id, type: t.type, note: b.note || '' });
      return c.json({ ok: true, task: t });
    } catch (e) { return c.json({ error: e.message }, e.status || 400); }
  });

  app.post('/api/reply-library/customers/:jid/stop-followup', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c); const g = guardContact(c, c.req.param('jid')); if (g.error) return g.error;
    const ws = g.ws; const jid = g.contact.jid;
    const r = await applyStopEffects(ws, jid, b.opportunity_id || '', x.u.id, b.reason || '客户要求停止联系：已立即停止沉默跟进并撤销待发队列', { source: 'operator', reason: b.reason || 'customer_stop' });
    store.addAudit(ws, x.u.id, 'reply.customer.stop_followup', jid, { canceledOutbox: r.canceled_outbox, canceledAi: r.canceled_ai, reason: b.reason || 'customer_stop' });
    return c.json({ ok: true, customer_id: jid, permanent: true, canceled_outbox: r.canceled_outbox, canceled_ai: r.canceled_ai, contact: getContact(jid), task: r.task });
  });

  app.post('/api/reply-library/customers/:jid/cancel-outbox', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const g = guardContact(c, c.req.param('jid')); if (g.error) return g.error;
    const b = await readBody(c);
    const n = store.cancelOutboxForCustomer(g.ws, g.contact.jid, b.reason || 'operator_cancel_pending');
    store.addAudit(g.ws, x.u.id, 'reply.outbox.cancel_pending', g.contact.jid, { canceled: n });
    return c.json({ ok: true, customer_id: g.contact.jid, canceled_outbox: n });
  });

  app.post('/api/reply-library/customers/:jid/resume-followup', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403, '只有主管/老板可以恢复已停止的沉默跟进');
    const b = await readBody(c); const g = guardContact(c, c.req.param('jid')); if (g.error) return g.error;
    if (b.confirm !== 'RESUME') return c.json({ error: '需要人工二次确认：confirm 必须为 RESUME' }, 400);
    const ws = g.ws; const jid = g.contact.jid;
    const openBlocking = store.listTasks(ws, { customerId: jid }).filter((t) => ['pending', 'acknowledged'].includes(t.status) && !['stop_followup', 'review_offer'].includes(t.type));
    if (openBlocking.length) {
      // 未结保护事项（真人/语言/付款/投诉/报价等）必须逐项处理后才能恢复，勾选 acknowledge 不能绕过
      return c.json({ error: '存在未结保护事项，恢复停联前请先处理或 resolve 对应任务：' + openBlocking.map((t) => `${t.type}#${t.id}`).join('、'), code: 'OPEN_BLOCKING_TASKS', tasks: openBlocking }, 409);
    }
    const holdReason = String(g.contact.ai_followup_hold_reason || '');
    const otherProtection = holdReason && holdReason !== 'customer_stop';
    if (otherProtection && b.scope !== holdReason) {
      return c.json({ error: `当前客户仍处于其他保护状态（${holdReason}），不能随停联恢复一并清除；请使用对应范围确认`, code: 'OTHER_PROTECTION_ACTIVE', hold_reason: holdReason }, 409);
    }
    const resumeTs = now();
    const items = [{ field_key: 'contact.explicit_stop', value: 'false', state: 'false', source_type: 'manager_resume', trusted: 1 }, { field_key: 'contact.followup_allowed', value: 'true', state: 'true', source_type: 'manager_resume', trusted: 1 }, { field_key: 'contact.resume_after', value: String(resumeTs), state: 'true', source_type: 'manager_resume', trusted: 1 }];
    if (otherProtection && holdReason === 'language_override') items.push({ field_key: 'customer.non_english_requested', value: 'false', state: 'false', source_type: 'manager_resume', trusted: 1 });
    store.upsertEvidence(ws, jid, b.opportunity_id || '', items, x.u.id);
    store.setCustomerState(ws, jid, { last_event: 'resumed', last_event_ts: resumeTs, resume_after_ts: resumeTs });
    resumeContact(ws, jid, x.u.id, !otherProtection);
    store.addAudit(ws, x.u.id, 'reply.customer.resume_followup', jid, { confirm: true, resume_after: resumeTs, scope: b.scope || 'stop_followup', other_protection: otherProtection || '' });
    return c.json({ ok: true, customer_id: jid, resumed_at: resumeTs, contact: getContact(jid) });
  });

  // ---------- 简单快捷回复工作台（人工选择/改写/确认发送；本地检索推荐，不调模型） ----------
  const QUICK_PH_RE = /\{\{[^}]+\}\}/;
  const quickPlaceholderWarn = (s) => QUICK_PH_RE.test(String(s || ''));
  const quickSlim = (card, extra = {}) => ({
    id: card.id, title_zh: card.title_zh || card.id, scope: card.scope === 'bags' ? 'bags' : 'general',
    stage_id: card.stage_id || '', stage_name: card.stage_name || '', scene_id: card.scene_id || '', scene_title: card.scene_title || '',
    zh: card.zh || '', en: card.en || '', keywords: Array.isArray(card.keywords) ? card.keywords.slice(0, 8) : [],
    favorite: !!card.favorite, status: card.status || '', action_type: card.action_type || '', ...extra,
  });
  function quickContextValues(ws, contact, cid, opp = '') {
    try {
      const turns = turnsOf(cid, 600);
      const ev = store.evidenceMap(ws, cid, opp || '');
      const ctx = brain.deriveContext({ turns, evidence: ev, contact, customerState: store.getCustomerState(ws, cid), opportunity_id: opp || '' });
      return ctx.values || {};
    } catch { return {}; }
  }
  function quickRenderCard(ws, card, contact, cid, opp = '', values = null) {
    const vals = values || quickContextValues(ws, contact, cid, opp);
    try {
      return { zh: brain.renderTemplate(card.zh || '', vals), en: brain.renderTemplate(card.en || '', vals), values: vals };
    } catch { return { zh: card.zh || '', en: card.en || '', values: vals }; }
  }
  function quickSendBlocked(ws, cid, contact) {
    try {
      const ev = store.evidenceMap(ws, cid, '');
      if (ev['contact.explicit_stop']?.state === 'true') return '客户已明确要求停止联系，不能发送';
      if (contact && Number(contact.ai_followup_hold) === 1 && contact.ai_followup_hold_reason === 'customer_stop') return '客户已明确停联，不能发送';
      if (ev['customer.non_english_requested']?.state === 'true' || (contact && contact.ai_followup_hold_reason === 'language_override')) return '客户明确要求非英语沟通，当前英文快捷回复已阻断';
    } catch {}
    return '';
  }

  app.get('/api/reply-library/quick/bootstrap', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const meta = store.getReplyMeta();
    const stats = store.replyStats(x.ws);
    return c.json({ ok: true, stages: meta.stages || [], stats, permissions: { send: canSend(x.u) } });
  });

  app.get('/api/reply-library/quick/cards', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const sp = new URL(c.req.url).searchParams;
    const scope = sp.get('scope') || '', stageId = sp.get('stage_id') || sp.get('stage') || '', q = String(sp.get('q') || '').trim().slice(0, 200);
    const favorite = sp.get('favorite') === '1', recent = sp.get('recent') === '1';
    const page = Math.max(1, Number(sp.get('page') || 1) || 1); const pageSize = Math.max(1, Math.min(60, Number(sp.get('pageSize') || 30) || 30));
    const keep = (c) => c && !c.action_type && c.status !== 'disabled' && !c.deleted_at;
    const matches = (c) => {
      if (scope && c.scope !== scope) return false;
      if (stageId && c.stage_id !== stageId) return false;
      if (q) { const hay = `${c.id} ${c.title_zh || ''} ${c.zh || ''} ${c.en || ''} ${(c.keywords || []).join(' ')} ${c.stage_name || ''} ${c.scene_title || ''}`.toLowerCase(); if (!hay.includes(q.toLowerCase())) return false; }
      return true;
    };
    let items = [], total = 0, pages = 1;
    if (recent) {
      const stageMap = new Map((store.getReplyMeta().stages || []).map((s) => [s.id, s.name]));
      const all = store.getFavoritesAndRecent(x.ws, x.u.id).recent.map((card) => ({ ...card, stage_name: stageMap.get(card.stage_id) || '', favorite: false })).filter(keep).filter(matches);
      total = all.length; pages = Math.max(1, Math.ceil(total / pageSize)); items = all.slice((page - 1) * pageSize, page * pageSize);
    } else {
      const r = store.searchCards(x.ws, { q, scope, stage: stageId, favorite: favorite ? '1' : '', kind: 'card', page, pageSize }, x.u.id);
      items = (r.items || []).filter(keep); total = r.total || 0; pages = r.pages || 1;
    }
    return c.json({ ok: true, items: items.map((card) => quickSlim(card, { zh: String(card.zh || '').slice(0, 600), en: String(card.en || '').slice(0, 600) })), total, page, pages, hasMore: page < pages });
  });

  app.get('/api/reply-library/quick/cards/:id', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const card = store.getCard(x.ws, c.req.param('id'));
    if (!card || card.deleted_at) return deny(c, 404, '快捷回复不存在');
    if (card.action_type) return c.json({ error: '内部动作卡不能作为快捷回复发送' }, 400);
    if (card.status === 'disabled') return c.json({ error: '该快捷回复已停用' }, 400);
    const cid = String(c.req.query('customer_id') || '');
    let contact = null; let rendered = { zh: card.zh || '', en: card.en || '' };
    if (cid) { const g = guardContact(c, cid); if (g.error) return g.error; contact = g.contact; rendered = quickRenderCard(x.ws, card, contact, cid, String(c.req.query('opportunity_id') || '')); }
    const fav = !!db.prepare('SELECT 1 FROM reply_favorites WHERE workspace_id=? AND operator_id=? AND card_id=?').get(x.ws, x.u.id, card.id);
    const stage = (store.getReplyMeta().stages || []).find((s) => s.id === card.stage_id);
    const scene = (() => { try { const r = db.prepare('SELECT title_zh FROM reply_scenes WHERE id=?').get(card.scene_id || ''); return r?.title_zh || ''; } catch { return ''; } })();
    return c.json({ ok: true, card: quickSlim({ ...card, favorite: fav, stage_name: stage?.name || '', scene_title: scene }), zh: rendered.zh, en: rendered.en, original_zh: card.zh || '', original_en: card.en || '' });
  });

  app.post('/api/reply-library/quick/recommend', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canRead(x.u)) return deny(c, 403);
    const b = await readBody(c); const cid = String(b.customer_id || ''); if (!cid) return c.json({ error: '缺少 customer_id' }, 400);
    const g = guardContact(c, cid); if (g.error) return g.error;
    const all = turnsOf(cid, 120).filter((t) => !t.deleted && t.type !== 'system');
    const last = all.slice(-8);
    const queryText = last.map((t) => `${t.text || ''} ${t.translated || ''}`).join(' ').replace(/\s+/g, ' ').trim().slice(0, 1800);
    let cands = [];
    if (queryText) {
      const r = store.searchCards(x.ws, { q: queryText, kind: 'card', page: 1, pageSize: 60 }, x.u.id);
      cands = (r.items || []).filter((card) => card && !card.action_type && card.status !== 'disabled' && !card.deleted_at);
    }
    if (!cands.length) {
      const r2 = store.searchCards(x.ws, { stage: 'S01', kind: 'card', page: 1, pageSize: 30 }, x.u.id);
      cands = (r2.items || []).filter((card) => card && !card.action_type && card.status !== 'disabled' && !card.deleted_at);
    }
    if (!cands.length) {
      const r3 = store.searchCards(x.ws, { kind: 'card', page: 1, pageSize: 30 }, x.u.id);
      cands = (r3.items || []).filter((card) => card && !card.action_type && card.status !== 'disabled' && !card.deleted_at);
    }
    const seen = new Set(); const items = [];
    const opp = String(b.opportunity_id || '');
    const values = quickContextValues(x.ws, g.contact, cid, opp); // 三条推荐共用一次上下文推导，避免重复查询/计算
    for (const card of cands) {
      const sig = `${card.title_zh || ''}|${card.scope || ''}`;
      if (seen.has(sig)) continue; seen.add(sig);
      const rendered = quickRenderCard(x.ws, card, g.contact, cid, opp, values);
      items.push(quickSlim(card, { zh: String(card.zh || '').slice(0, 600), en: String(card.en || '').slice(0, 600), rendered_zh: rendered.zh.slice(0, 600), rendered_en: rendered.en.slice(0, 600), rank: items.length + 1 }));
      if (items.length >= 3) break;
    }
    return c.json({ ok: true, items, query_excerpt: queryText.slice(0, 160), recent_messages: last.slice(-4).map((t) => ({ dir: t.dir, text: String(t.translated || t.text || '').slice(0, 160), ts: t.ts || 0 })), engine: 'local-search' });
  });

  app.post('/api/reply-library/quick/translate', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c); const text = String(b.text || '').trim();
    if (!text) return c.json({ error: '请先输入要翻译的内容' }, 400);
    if (text.length > 4000) return c.json({ error: '内容过长（最多 4000 字）' }, 400);
    if (quickPlaceholderWarn(text)) return c.json({ error: '文案里还有未填写的 {{占位符}}，请先填写或删除后再翻译', code: 'PLACEHOLDER_REMAINS' }, 400);
    const from = b.from === 'en' ? 'en' : 'zh'; const to = from === 'en' ? 'zh' : 'en';
    let out = ''; let provider = 'local-dictionary';
    if (typeof deps.translateText === 'function') {
      try {
        const tr = await deps.translateText(text, { from, to, priority: true });
        out = typeof tr === 'string' ? tr : String(tr?.text || tr?.out || tr?.translated || '');
        provider = typeof tr === 'object' && tr?.provider ? String(tr.provider) : 'model';
      } catch (e) { return c.json({ error: '翻译失败：' + (e.message || '翻译服务不可用，请手动填写') }, 502); }
    } else {
      out = brain.translateSim(text, { from, to }).text;
    }
    if (!out.trim()) return c.json({ error: '未得到翻译结果，请手动修改' }, 502);
    return c.json({ ok: true, text: out.trim(), from, to, provider });
  });

  app.post('/api/reply-library/quick/send', async (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canSend(x.u)) return deny(c, 403);
    const b = await readBody(c); const cid = String(b.customer_id || ''); if (!cid) return c.json({ error: '缺少 customer_id' }, 400);
    const g = guardContact(c, cid); if (g.error) return g.error;
    const zh = String(b.zh_text || '').trim(); const en = String(b.en_text || '').trim();
    if (!zh) return c.json({ error: '中文内容不能为空' }, 400);
    if (!en) return c.json({ error: '英文内容不能为空' }, 400);
    if (zh.length > 4000) return c.json({ error: '中文内容过长（最多 4000 字）' }, 400);
    if (en.length > 4000) return c.json({ error: '英文内容过长（最多 4000 字）' }, 400);
    if (/[\u4e00-\u9fff]/.test(en)) return c.json({ error: '发给客户的英文里不能夹带中文，请修改后再发送' }, 400);
    if (quickPlaceholderWarn(zh) || quickPlaceholderWarn(en)) return c.json({ error: '文案里还有未填写的 {{占位符}}，请填写完整后再发送', code: 'PLACEHOLDER_REMAINS' }, 400);
    let card = null;
    if (b.card_id) {
      card = store.getCard(x.ws, String(b.card_id));
      if (!card || card.deleted_at) return c.json({ error: '快捷回复不存在' }, 404);
      if (card.action_type) return c.json({ error: '内部动作卡不能发送' }, 400);
      if (card.status === 'disabled') return c.json({ error: '该快捷回复已停用' }, 400);
    }
    const blocked = quickSendBlocked(x.ws, cid, g.contact);
    if (blocked) return c.json({ error: blocked }, 400);
    try {
      let sent;
      if (typeof deps.sendQuickReply === 'function') sent = await deps.sendQuickReply(cid, en, { zh_text: zh, card_id: card?.id || '', actor: x.u.id });
      else sent = { sent: en, original: zh, id: 'local_' + crypto.randomUUID().slice(0, 10), simulated: true };
      const ts = now(); const id = sent?.id || ('hm-' + ts + '-' + Math.random().toString(36).slice(2, 8));
      const textSent = sent?.sent || en;
      if (card) { try { store.markRecent(x.ws, x.u.id, card.id); } catch {} }
      store.addAudit(x.ws, x.u.id, 'reply.quick.send', id, { customer_id: cid, card_id: card?.id || '', simulated: !!sent?.simulated });
      return c.json({
        ok: true, simulated: !!sent?.simulated, card_id: card?.id || '',
        message: {
          id, jid: cid, dir: 'out', sender: 'human', type: 'text', text: textSent, translated: zh, zh_text: zh, en_text: textSent, ts,
          meta: JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: 'en', quick_reply: 1, card_id: card?.id || '', simulated: sent?.simulated ? 1 : 0 }),
          reply_to: sent?.reply_to || '',
        },
      });
    } catch (e) { return c.json({ error: e.message || '发送失败' }, 400); }
  });

  app.get('/api/reply-library/audit', (c) => {
    const x = ctxOf(c); if (!x) return deny(c, 401); if (!canManage(x.u)) return deny(c, 403);
    return c.json({ items: store.recentAudit(x.ws, Number(c.req.query('limit') || 30)) });
  });
}

const inflightModel = new Set();