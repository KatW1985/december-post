/**
 * POST /api/cards
 * 创建贺卡短链接记录，写入 Workers KV（绑定名 CARDS，key = card:<id>）。
 * 仅接受同源 JSON，严格白名单校验，不记录祝词到日志。
 */

const MAX_BODY_BYTES = 16 * 1024;
const ID_BYTES = 12; // -> 16 字符 Base64URL
const ID_PATTERN = /^[A-Za-z0-9_-]{12,32}$/;

// 与 V23 index.html 中的常量保持一致
const COVER_COUNT = 7;
const PAPER_COUNT = 5;
const ENV_COUNT = 3;
const INKS = ['#e9b66e', '#fff0d4', '#73241c', '#344d37', '#26263d'];
const FONTS = ['sans', 'serif', 'script'];
const TEXT_SIZES = ['s', 'm', 'l'];
const ALIGNS = ['left', 'center', 'right'];
const SEALS = ['star', 'tree', 'snow'];
const SEAL_COLORS = ['red', 'gold', 'green'];
const LANGS = ['cn', 'en'];
const STICKER_KEYS = ['star', 'snow', 'holly', 'reindeer', 'tree', 'candle', 'flower', 'bells'];

const MAX_STICKERS = 20;
const TEXT_LIMITS = { to: 80, message: 500, from: 80 };
const STICKER_RANGE = { x: [8, 92], y: [8, 92], s: [0.5, 1.8], r: [-180, 180] };

// 轻量防滥用：单个 isolate 内的内存计数，重启即失效，仅作第一道门槛。
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 10;
const RATE_BUCKET_LIMIT = 5000;
const rateBuckets = new Map();

function jsonHeaders() {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
}

function fail(status, error) {
  return new Response(JSON.stringify({ ok: false, error }), { status, headers: jsonHeaders() });
}

function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'anonymous';
}

function rateLimited(request) {
  const key = clientKey(request);
  const now = Date.now();
  if (rateBuckets.size > RATE_BUCKET_LIMIT) rateBuckets.clear();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_MAX;
}

function sameOrigin(request) {
  let host;
  try {
    host = new URL(request.url).host;
  } catch (e) {
    return false;
  }
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch (e) {
      return false;
    }
  }
  // 无 Origin 头（非浏览器同源导航 / 服务端调用）：拒绝显式跨站请求
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
}

function codePoints(str) {
  return Array.from(str).length;
}

function bad(field) {
  return { ok: false, field };
}

function pickInt(value, max, fallback) {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= max) return bad('range');
  return { ok: true, value };
}

function pickEnum(value, allowed, fallback) {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'string' || !allowed.includes(value)) return bad('enum');
  return { ok: true, value };
}

function pickText(value, max, fallback) {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'string') return bad('type');
  if (codePoints(value) > max) return bad('length');
  return { ok: true, value };
}

function pickStickers(value) {
  if (value === undefined) return { ok: true, value: [] };
  if (!Array.isArray(value)) return bad('type');
  if (value.length > MAX_STICKERS) return bad('length');
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('type');
    if (typeof item.k !== 'string' || !STICKER_KEYS.includes(item.k)) return bad('enum');
    const nums = {};
    for (const field of ['x', 'y', 's', 'r']) {
      const raw = item[field];
      const [min, max] = STICKER_RANGE[field];
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) return bad('range');
      nums[field] = raw;
    }
    out.push({ k: item.k, x: nums.x, y: nums.y, s: nums.s, r: nums.r });
  }
  return { ok: true, value: out.map((s, i) => ({ id: i + 1, ...s })) };
}

function normalize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('body');
  const card = {};

  const cover = pickInt(input.cover, COVER_COUNT, 0);
  if (!cover.ok) return cover;
  const paper = pickInt(input.paper, PAPER_COUNT, 0);
  if (!paper.ok) return paper;
  const env = pickInt(input.env, ENV_COUNT, 0);
  if (!env.ok) return env;

  let ink = null;
  if (input.ink !== undefined && input.ink !== null) {
    if (typeof input.ink !== 'string' || !INKS.includes(input.ink)) return bad('enum');
    ink = input.ink;
  }

  const font = pickEnum(input.font, FONTS, 'serif');
  if (!font.ok) return font;
  const textSize = pickEnum(input.textSize, TEXT_SIZES, 'm');
  if (!textSize.ok) return textSize;
  const align = pickEnum(input.align, ALIGNS, 'center');
  if (!align.ok) return align;
  const seal = pickEnum(input.seal, SEALS, 'star');
  if (!seal.ok) return seal;
  const sealColor = pickEnum(input.sealColor, SEAL_COLORS, 'red');
  if (!sealColor.ok) return sealColor;
  const lang = pickEnum(input.lang, LANGS, 'cn');
  if (!lang.ok) return lang;

  for (const field of ['to', 'message', 'from']) {
    const picked = pickText(input[field], TEXT_LIMITS[field], '');
    if (!picked.ok) return picked;
    card[field] = picked.value;
  }

  const stickers = pickStickers(input.stickers);
  if (!stickers.ok) return stickers;

  return {
    ok: true,
    card: {
      cover: cover.value,
      paper: paper.value,
      ink,
      font: font.value,
      textSize: textSize.value,
      align: align.value,
      to: card.to,
      message: card.message,
      from: card.from,
      env: env.value,
      seal: seal.value,
      sealColor: sealColor.value,
      stickers: stickers.value,
      lang: lang.value,
    },
  };
}

function makeId() {
  const bytes = new Uint8Array(ID_BYTES);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function uniqueId(env) {
  for (let i = 0; i < 5; i += 1) {
    const id = makeId();
    if (!ID_PATTERN.test(id)) continue;
    const existing = await env.CARDS.get(`card:${id}`);
    if (!existing) return id;
  }
  return null;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env || !env.CARDS) return fail(503, 'storage_unavailable');
  if (!sameOrigin(request)) return fail(403, 'cross_origin_blocked');
  if (rateLimited(request)) return fail(429, 'rate_limited');

  const contentType = request.headers.get('content-type') || '';
  if (!/^application\/json\b/i.test(contentType)) return fail(415, 'unsupported_media_type');

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared && declared > MAX_BODY_BYTES) return fail(413, 'payload_too_large');

  let raw;
  try {
    raw = await request.text();
  } catch (e) {
    return fail(400, 'unreadable_body');
  }
  if (raw.length > MAX_BODY_BYTES) return fail(413, 'payload_too_large');

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return fail(400, 'invalid_json');
  }

  const checked = normalize(parsed);
  if (!checked.ok) return fail(400, `invalid_field:${checked.field}`);

  let id;
  try {
    id = await uniqueId(env);
  } catch (e) {
    return fail(503, 'storage_unavailable');
  }
  if (!id) return fail(503, 'id_collision');

  const record = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    card: checked.card,
  };

  try {
    await env.CARDS.put(`card:${id}`, JSON.stringify(record));
  } catch (e) {
    return fail(503, 'storage_unavailable');
  }

  const url = new URL(`/c/${id}`, request.url).toString();
  return new Response(JSON.stringify({ id, url }), { status: 201, headers: jsonHeaders() });
}

export async function onRequestGet() {
  return new Response(JSON.stringify({ ok: true, service: 'december-post-cards', method: 'POST' }), {
    status: 200,
    headers: jsonHeaders(),
  });
}

export async function onRequest(context) {
  const method = context.request.method.toUpperCase();
  if (method === 'POST') return onRequestPost(context);
  if (method === 'GET') return onRequestGet();
  return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
    status: 405,
    headers: { ...jsonHeaders(), allow: 'GET, POST' },
  });
}
