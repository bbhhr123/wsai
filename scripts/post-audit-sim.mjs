// 对 512 模拟结果做离线补充审计：客户只报大类（女包/女士包）却追问托特/斜挎/单肩
import fs from 'node:fs';
const inFile = process.argv[2];
const outFile = process.argv[3] || inFile.replace(/\.json$/i, '-audited.json');
const raw = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const results = raw.results || [];
let added = 0;
for (const r of results) {
  const turns = r.turns || [];
  const checks = Array.isArray(r.checks) ? r.checks : [];
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const turnNo = t.turn || (i + 1);
    const custBefore = turns.slice(0, i + 1).map((x) => String(x.customer || '') + ' ' + String(x.customerZh || '')).join('\n');
    const aiText = (t.bubbles || []).map((b) => String(b.t || '')).join('\n');
    const custSub = /totes?|crossbody|shoulder|斜挎|托特|单肩|bandolera|hombro|كتف/i.test(custBefore);
    const custKind = /handbag|women'?s? bags|ladies.?\s*handbags?|女包|女士包|bolsos de mujer/i.test(custBefore);
    // 只在“问句”里追问细分款式才算问题；目录/品类介绍里的列举不算
    const sentences = aiText.split(/(?<=[.!?。！？])\s+|\n+|(?<=[\u{1F300}-\u{1FAFF}\u2600-\u27BF])\s+/u).filter(Boolean);
    const aiSub = sentences.some((s) => {
      if (/sample|muestra|échantillon|样本|样品|打样|寄样|which style should we price|哪一款的价格|按哪款核算/i.test(s)) return false;
      const isQuestion = /[?？]/.test(s) || /\b(?:which|what|prefer|looking for|interested in|do you want|would you like)\b|哪款|哪种|偏好|想要/i.test(s);
      if (!isQuestion) return false;
      // 明确列举托特/斜挎/单肩等细分款式的问句
      if (/totes?|crossbody|shoulder|斜挎|托特|单肩|bandolera|hombro|كتف/i.test(s)) return true;
      // 泛问“哪些款式/哪几款”也属于没到选款阶段就追问
      return /(?:which|what)\s+(?:specific\s+)?styles?\b[^.?!]{0,45}(?:mind|lean|consider|prefer|interest|catch|like)|any\s+styles?\s+(?:catching|in\s+mind|you)|how many styles?\b|(?:any|some)\s+preferences?\s+(?:on|for)\s+(?:(?:the\s+)?styles?|designs?)|(?:style|design)\s+preferences?\b|style\s+in\s+mind|哪些款式|哪几款|什么款式|哪些款|风格偏好|款式偏好/i.test(s);
    });
    const code = `substyle_interrogation:turn${turnNo}`;
    if (custKind && !custSub && aiSub && !checks.some((x) => String(x).startsWith('substyle_interrogation'))) {
      checks.push(code);
      added++;
    }
  }
  r.checks = [...new Set(checks)];
}
fs.writeFileSync(outFile, JSON.stringify(raw, null, 1));
const counts = {};
for (const r of results) for (const c of r.checks || []) { const k = String(c).split(':')[0]; counts[k] = (counts[k] || 0) + 1; }
console.log('post-audit added', added, 'file', outFile, 'checkCounts', counts, 'clean', results.filter((r) => !(r.checks || []).length).length, '/', results.length);