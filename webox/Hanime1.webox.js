(function () {
'use strict';

const SITE = 'https://hanime1.me';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36';
const VIDEO_ID = /^[1-9]\d{0,15}$/;
const GENRES = ['新番預告', '裏番', '泡麵番', 'Motion Anime', '3DCG', '2.5D', '2D動畫', 'AI生成', 'MMD', 'Cosplay'];
const ORDERS = ['最新上市', '最新上傳', '他們在看', '本日排行'];
const CHANNELS = [
  { value: 'home', label: '首頁推薦' },
  { value: 'all', label: '全部影片' },
  ...GENRES.map(value => ({ value, label: value }))
];

function text(value, maxlength = 240) {
  return typeof value === 'string' ? value.trim().slice(0, maxlength) : '';
}

function httpsUrl(ctx, value, base) {
  const input = text(value, 8192);
  if (!input) return '';
  try {
    const url = ctx.url.resolve(input, base);
    return /^https:\/\/(?![^/?#]*@)/i.test(url) ? url : '';
  } catch (_) { return ''; }
}

function ownPath(address) {
  return address.startsWith(SITE + '/') ? address.slice(SITE.length).split(/[?#]/, 1)[0] : '';
}

function queryValue(address, name) {
  const value = new RegExp(`[?&]${name}=([^&#]*)`).exec(address.split('#', 1)[0])?.[1];
  if (value == null) return '';
  try { return decodeURIComponent(value.replace(/\+/g, ' ')); }
  catch (_) { return ''; }
}

function idFromLink(ctx, href, base) {
  const address = httpsUrl(ctx, href, base);
  if (ownPath(address) !== '/watch') return '';
  const id = queryValue(address, 'v');
  return VIDEO_ID.test(id) ? id : '';
}

function watchUrl(ctx, id) {
  if (!VIDEO_ID.test(id)) ctx.fail('NOT_FOUND', '影片编号无效');
  return SITE + '/watch?v=' + id;
}

async function loadPage(ctx, path, query) {
  ctx.signal.throwIfAborted();
  const response = await ctx.http.get(SITE + path, {
    ...(query ? { query } : {}), responseType: 'text', timeoutMs: 12000, maxResponseBytes: 2097152,
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.7' }
  });
  const status = response.status;
  if (response.headers['cf-mitigated'] === 'challenge') ctx.fail('INTERACTION_REQUIRED', '站点要求在原网页完成验证', { httpStatus: status });
  if (status === 401 || status === 403) ctx.fail('AUTH_REQUIRED', '站点拒绝当前请求', { httpStatus: status });
  if (status === 404 || status === 410) ctx.fail('NOT_FOUND', '页面或影片不存在', { httpStatus: status });
  if (status === 429) ctx.fail('RATE_LIMITED', '请求过于频繁，请稍后重试', { httpStatus: status });
  if (status < 200 || status >= 300) ctx.fail('NETWORK', '站点页面请求失败', { httpStatus: status });
  if (!ownPath(response.url)) ctx.fail('NETWORK', '站点跳转到其他来源');
  const $ = ctx.html.load(response.data || '');
  if ($('#challenge-form').length || /^just a moment/i.test($('title').text().trim())) {
    ctx.fail('INTERACTION_REQUIRED', '站点要求在原网页完成验证');
  }
  return { $, url: response.url };
}

function cards(ctx, { $, url }) {
  const items = new Map();
  $('a.video-link[href], .home-rows-videos-wrapper > a[href]').each((_, node) => {
    const link = $(node);
    const id = idFromLink(ctx, link.attr('href'), url);
    const title = text(link.find('.title, .home-rows-videos-title').first().text());
    if (!id || !title || items.has(id)) return;
    const poster = httpsUrl(ctx, link.find('img[src]').first().attr('src'), url);
    const subtitle = text(link.find('.duration').first().text(), 80);
    items.set(id, {
      id, title, kind: 'unknown', ...(poster ? { poster } : {}), ...(subtitle ? { subtitle } : {}),
      ...(ctx.capabilities.externalUrl ? { externalUrl: watchUrl(ctx, id) } : {})
    });
  });
  return [...items.values()];
}

function pageNumber(ctx, cursor) {
  if (cursor == null) return 1;
  if (!/^[1-9]\d{0,4}$/.test(cursor)) ctx.fail('INVALID_RESPONSE', '分页游标无效');
  return Number(cursor);
}

async function resultPage(ctx, req, keyword = '') {
  const page = pageNumber(ctx, req.cursor);
  const params = {};
  if (keyword) params.query = keyword;
  if (GENRES.includes(req.filters?.channel)) params.genre = req.filters.channel;
  if (ORDERS.includes(req.filters?.order)) params.sort = req.filters.order;
  const document = await loadPage(ctx, '/search', { ...params, page });
  const { $, url } = document;
  const items = cards(ctx, document);
  const next = page < 99999 && items.length > 0 && $('a[rel="next"][href]').toArray().some(node => {
    const target = httpsUrl(ctx, $(node).attr('href'), url);
    return ownPath(target) === '/search' && queryValue(target, 'page') === String(page + 1) &&
      Object.entries(params).every(([name, value]) => queryValue(target, name) === value);
  });
  return { items, nextCursor: next ? String(page + 1) : null };
}

function playlist(ctx, { $, url }, id, title) {
  const episodes = new Map();
  $('.playlist-scroll-node h4.video-title a[href]').each((_, node) => {
    const link = $(node);
    const key = idFromLink(ctx, link.attr('href'), url);
    const name = text(link.text());
    if (key && name && !episodes.has(key)) episodes.set(key, { id: key, name });
  });
  const entries = [...episodes.values()];
  if (!episodes.has(id)) entries.unshift({ id, name: title });
  return entries;
}

function mediaSources(ctx, { $, url }) {
  const seen = new Set();
  const names = new Set();
  const sources = [];
  $('video#player > source[src]').each((_, node) => {
    const source = $(node);
    const address = httpsUrl(ctx, source.attr('src'), url);
    if (!address || seen.has(address) || sources.length >= 16) return;
    const type = text(source.attr('type')).split(';')[0].toLowerCase();
    if (type !== 'video/mp4' && !/\.mp4(?:[?#]|$)/i.test(address)) return;
    const size = text(source.attr('size'), 10);
    const quality = /^[1-9]\d{2,3}$/.test(size) ? size : '';
    const key = quality || 'default';
    let id = 'mp4-' + key;
    if (names.has(id)) id += '-' + (sources.length + 1);
    seen.add(address);
    names.add(id);
    sources.push({
      id, name: quality ? quality + 'p' : 'MP4', url: address, mime: 'video/mp4',
      headers: { Referer: url, 'User-Agent': USER_AGENT }
    });
  });
  return sources;
}

WeBox.define({
  api: '1.5', id: 'dev.webox.hanime1', name: 'Hanime1.me', version: '1.0.0',
  allowHttp: false, requires: ['html'], cache: { list: 180, detail: 180 },

  async filters() {
    return [
      { key: 'channel', label: '分類', type: 'select', options: CHANNELS, default: 'home', searchable: true },
      { key: 'order', label: '排序', type: 'select', default: 'default',
        options: [{ value: 'default', label: '站點預設' }, ...ORDERS.map(value => ({ value, label: value }))],
        showWhen: { key: 'channel', oneOf: ['all', ...GENRES] } }
    ];
  },

  async list(ctx, req) {
    if ((req.filters?.channel || 'home') !== 'home') return resultPage(ctx, req);
    if (req.cursor != null) return { items: [], nextCursor: null };
    return { items: cards(ctx, await loadPage(ctx, '/')), nextCursor: null };
  },

  async search(ctx, req) {
    const query = text(req.query, 200);
    return query ? resultPage(ctx, req, query) : { items: [], nextCursor: null };
  },

  async detail(ctx, req) {
    const page = watchUrl(ctx, req.id);
    const document = await loadPage(ctx, '/watch', { v: req.id });
    const { $, url } = document;
    const title = text($('#shareBtn-title').first().text() || $('meta[property="og:title"]').attr('content'));
    if (!title) ctx.fail('INVALID_RESPONSE', '播放页没有返回影片标题');
    const poster = httpsUrl(ctx, $('meta[property="og:image"]').attr('content') || $('video#player').attr('poster'), url);
    const summary = text($('meta[property="og:description"]').attr('content'), 8000);
    const episodes = playlist(ctx, document, req.id, title);
    return {
      id: req.id, title, kind: episodes.length > 1 ? 'series' : 'movie',
      ...(poster ? { poster } : {}), ...(summary ? { summary } : {}),
      ...(ctx.capabilities.externalUrl ? { externalUrl: page } : {}),
      groups: [{ id: 'main', name: episodes.length > 1 ? '播放列表' : '播放', episodes }]
    };
  },

  async play(ctx, req) {
    if (req.groupId !== 'main' || !VIDEO_ID.test(req.contentId) || !VIDEO_ID.test(req.episodeId)) {
      ctx.fail('NOT_FOUND', '影片或选集编号无效');
    }
    const document = await loadPage(ctx, '/watch', { v: req.episodeId });
    const sources = mediaSources(ctx, document);
    if (!sources.length) ctx.fail('NOT_FOUND', '播放页没有返回可用的 HTTPS MP4 地址');
    return { sources };
  }
});
})();
