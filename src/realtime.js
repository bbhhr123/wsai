// 轻量 SSE 实时推送中心：新消息 / 回执 / 译文 / 转人工 / 联系人变更毫秒级推给已登录网页
// 不依赖任何第三方，不轮询数据库；每个已登录标签页 1 条长连接，空闲只发心跳（每 25 秒一次，几乎零 CPU）。
const clients = new Set();

export function sseSubscribe(send) {
  clients.add(send);
  return () => clients.delete(send);
}

export function sseClientCount() {
  return clients.size;
}

export function ssePublish(event, data) {
  if (!clients.size) return;
  let payload;
  try {
    payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  } catch { return; }
  for (const send of clients) {
    try { send(payload); } catch { clients.delete(send); }
  }
}