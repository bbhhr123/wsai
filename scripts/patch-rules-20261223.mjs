import fs from 'node:fs';
const pf = 'data/kb/sales_playbook.json';
const pb = JSON.parse(fs.readFileSync(pf, 'utf8'));
pb.review_rules[1].rule = '首轮首次来消息（模型回复和模板兜底都必须）先用有温度的人设自我介绍（如 Hi! This is Gao from Orient Carry 👋 We are a bag manufacturer and export partner based in China.）接住问候和来意，再问一个自然的问题；客户明确索要目录/画册/官网/设计/实拍图时，先用销售话术问清要什么种类/具体款式/用途，等客户回答后再发最相关真实链接和实拍图，不直接甩链接。';
pb.review_rules[16].rule = '首次问候/泛询盘先自然热情的人设开场（如 Hi! This is Gao from Orient Carry 👋 We are a bag manufacturer and export partner based in China），再问一个轻的品类/用途问题；不要所有会话都用同一句 “Are you looking for backpacks, handbags, travel bags or something else?”，可换更口语的变体。';
pb.updatedAt = '2026-12-23 17:20';
fs.writeFileSync(pf, JSON.stringify(pb, null, 2));
console.log(pb.review_rules[1].rule.length, pb.review_rules[16].rule);