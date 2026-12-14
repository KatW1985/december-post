/**
 * GET /c/[id]
 * 读取 KV 中的贺卡记录，注入静态首页的 <script id="saved"> 节点后返回 HTML。
 * 不跳转到 #card= 长地址；私人祝词不作为 HTML 解析。
 */

const ID_PATTERN = /^[A-Za-z0-9_-]{12,32}$/;
const SAVED_MARKER_START = '<script id="saved" type="application/json">';
const SAVED_BLOCK = /(<script id="saved" type="application\/json">)[\s\S]*?(<\/script>)/;

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

function escapeJson(json) {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function messagePage(status, title, detail) {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${title}</title>
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1512;color:#f3ead9;font:16px/1.7 -apple-system,"PingFang SC","Helvetica Neue",sans-serif;padding:24px;text-align:center}
.card{max-width:420px}
h1{font-size:20px;font-weight:600;letter-spacing:.02em;margin:0 0 12px}
p{margin:0 0 20px;color:#c9bfab;font-size:14px}
button{appearance:none;border:1px solid #7d6a4a;background:transparent;color:#f3ead9;font:inherit;font-size:14px;padding:10px 22px;border-radius:999px;cursor:pointer}
button:hover{background:#1b231e}
</style></head><body><div class="card">
<h1>${title}</h1>
<p>${detail}</p>
<button type="button" onclick="location.reload()">重试 · Retry</button>
</div></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

export async function onRequestGet(context) {
  const { request, env, params } = context;
  const id = String((params && params.id) || '');

  if (!ID_PATTERN.test(id)) {
    return messagePage(400, '链接格式不正确', '这个贺卡链接不完整，请向发送者索要完整链接。<br>This card link looks incomplete.');
  }

  if (!env || !env.CARDS || !env.ASSETS) {
    return messagePage(503, '贺卡暂时无法打开', '服务尚未完成配置，请稍后重试。<br>The service is not configured yet.');
  }

  let raw = null;
  try {
    raw = await env.CARDS.get(`card:${id}`);
  } catch (e) {
    return messagePage(503, '贺卡暂时无法打开', '读取贺卡时出现问题，请稍后重试。<br>We could not read this card. Please try again.');
  }

  if (!raw) {
    return messagePage(404, '贺卡正在同步，请稍后重试', '新生成的贺卡可能需要约一分钟才能在全球节点生效。<br>This card may take up to a minute to sync.');
  }

  let record;
  try {
    record = JSON.parse(raw);
  } catch (e) {
    return messagePage(503, '贺卡暂时无法打开', '贺卡数据异常，请稍后重试。<br>This card data is unreadable.');
  }

  const card = record && record.card;
  if (!card || typeof card !== 'object') {
    return messagePage(503, '贺卡暂时无法打开', '贺卡数据不完整，请稍后重试。<br>This card data is incomplete.');
  }

  let asset;
  try {
    asset = await env.ASSETS.fetch(new URL('/', request.url));
  } catch (e) {
    return messagePage(502, '贺卡暂时无法打开', '页面资源加载失败，请稍后重试。<br>The page asset could not be loaded.');
  }
  if (!asset || !asset.ok) {
    return messagePage(502, '贺卡暂时无法打开', '页面资源加载失败，请稍后重试。<br>The page asset could not be loaded.');
  }

  const html = await asset.text();
  const matches = html.match(new RegExp(SAVED_BLOCK.source, 'g')) || [];
  if (matches.length !== 1 || !html.includes(SAVED_MARKER_START)) {
    return messagePage(500, '贺卡暂时无法打开', '页面模板不符合预期，请联系网站维护者。<br>The page template is unexpected.');
  }

  const payload = escapeJson(JSON.stringify(card));
  const output = html.replace(SAVED_BLOCK, (match, open, close) => `${open}${payload}${close}`);

  return new Response(output, { status: 200, headers: PAGE_HEADERS });
}

export async function onRequest(context) {
  const method = context.request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return onRequestGet(context);
  return new Response('Method Not Allowed', {
    status: 405,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', allow: 'GET, HEAD' },
  });
}
