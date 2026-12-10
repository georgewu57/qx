const JUZI_SITE = "https://www.mgnacg.com/";
const JUZI_SECTIONS = [
  { value: "home", label: "首页推荐" },
  { value: "season", label: "当季新番", match: /当季新番|當季新番/ },
  { value: "recent", label: "最近更新", match: /最近更新|近期更新|最新更新/ },
  { value: "bd", label: "BD 动漫", match: /\bBD\s*(?:动漫|動漫)/i },
  { value: "movie", label: "剧场版", match: /剧场版|劇場版/ },
  { value: "rank", label: "动漫排行榜" }
];
const JUZI_ID = /^[1-9]\d{0,17}$/;
const JUZI_DETAIL = /^\/media\/([1-9]\d{0,17})\/?$/;
const JUZI_EPISODE = /^\/bangumi\/([1-9]\d{0,17})-([1-9]\d{0,17})-([1-9]\d{0,17})\/?$/;
const juziCache = new Map();

WeBox.define({
  api: "1.5", id: "com.mgnacg.webox.vod", name: "橘子动漫", version: "1.0.1",
  allowHttp: true, requires: ["html", "browserSession"],
  cache: { list: 180, detail: 60, filters: 3600 },
  settings: { fields: [
    { key: "site", label: "站点地址", type: "url", required: true, default: JUZI_SITE,
      help: "使用官网站内搜索；网站要求验证码时会明确提示。" },
    { key: "timeout", label: "请求超时（秒）", type: "number", default: 20, min: 5, max: 35, step: 1 }
  ] },
  filters() {
    return [{ key: "category", label: "栏目", type: "select", default: "home",
      options: JUZI_SECTIONS.map(function (x) { return { value: x.value, label: x.label }; }) }];
  },
  async list(ctx, req) {
    const cfg = juziConfig(ctx), selected = (req.filters && req.filters.category) || "home";
    if (!JUZI_SECTIONS.some(function (x) { return x.value === selected; })) ctx.fail("CONFIG_REQUIRED", "请重新选择栏目", { stage: "list" });
    const refresh = req.cursor === null && req.refresh === true;
    const snapshot = await juziCatalog(ctx, cfg, selected === "rank", refresh);
    return juziPage(ctx, snapshot[selected] || [], req);
  },
  async search(ctx, req) {
    const cfg = juziConfig(ctx), query = String(req.query || "").trim();
    if (!query) return { items: [], nextCursor: null };
    let path = "/search/-------------/?wd=" + encodeURIComponent(query);
    if (req.cursor !== null) {
      let cursor;
      try { cursor = JSON.parse(req.cursor); } catch (_) { /* Invalid cursor is reported below. */ }
      if (!cursor || cursor.query !== query || typeof cursor.path !== "string" ||
          !cursor.path.startsWith("/search/") || /[\\\r\n#]/.test(cursor.path)) {
        ctx.fail("INVALID_RESPONSE", "搜索分页已过期，请重新搜索", { stage: "search" });
      }
      path = cursor.path;
    }
    const page = await juziGet(ctx, cfg, cfg.origin + path, "search");
    if (juziOrigin(ctx, page.url) !== cfg.origin || !juziPath(ctx, page.url, cfg.origin).startsWith("/search/")) {
      ctx.fail("INVALID_RESPONSE", "搜索页面发生异常跳转", { stage: "search" });
    }
    const $ = ctx.html.load(page.text); $("template,script,style").remove();
    if ($("input[name='verify'],.ds-verify,.verify-submit").length || /请输入验证码|請輸入驗證碼/.test($("body").text())) {
      ctx.fail("INTERACTION_REQUIRED", "官网搜索要求验证码，本次无法读取搜索结果", { stage: "search", recoverable: true });
    }
    const doc = { $: $, url: page.url }, cards = juziTiles(ctx, cfg, doc, $(".public-list-box"));
    $("a[href]").each(function (_, element) {
      const link = $(element), href = juziAbsolute(ctx, link.attr("href"), page.url);
      if (!JUZI_DETAIL.test(juziPath(ctx, href, cfg.origin))) return;
      const img = link.find("img").first();
      const title = link.attr("title") || img.attr("alt") || link.find(".time-title,.search-title,h3,h4").first().text() || link.text();
      const card = juziCard(ctx, cfg, page.url, title, href, juziPicture(ctx, img, page.url));
      if (card) cards.push(card);
    });
    let next = null;
    $("a[href]").each(function (_, element) {
      const link = $(element), label = juziText(link.text(), 80);
      if (next || !(link.attr("rel") === "next" || /^(?:下一页|下一頁|下页|下頁|Next|›|»|>)$/i.test(label))) return;
      const url = juziAbsolute(ctx, link.attr("href"), page.url), route = juziPath(ctx, url, cfg.origin);
      if (route.startsWith("/search/") && url !== page.url && url !== cfg.origin + path) next = url.slice(cfg.origin.length);
    });
    const items = juziDistinct(cards);
    if (!items.length && !/没有|未找到|暂无|共\s*0|搜索结果|搜索結果/.test($("body").text())) {
      ctx.fail("INVALID_RESPONSE", "官网搜索页面结构已变化", { stage: "search" });
    }
    return { items: items, nextCursor: next ? JSON.stringify({ query: query, path: next }) : null };
  },
  async detail(ctx, req) {
    const cfg = juziConfig(ctx);
    if (!JUZI_ID.test(req.id || "")) ctx.fail("NOT_FOUND", "该作品标识无效，请从首页重新打开", { stage: "detail" });
    const doc = await juziDocument(ctx, cfg, "/media/" + req.id + "/", "detail");
    const $ = doc.$, info = $(".detail-info").first();
    const title = juziText(info.find(".slide-info-title").first().text(), 240) ||
      juziText($("meta[property='og:title']").first().attr("content"), 240);
    if (!info.length || !title) ctx.fail("NOT_FOUND", "未找到所选作品的详情", { stage: "detail" });
    const groups = juziEpisodes(ctx, doc, cfg, req.id);
    const poster = juziPicture(ctx, $(".detail-pic img").first(), doc.url) ||
      juziAbsolute(ctx, $("meta[property='og:image']").first().attr("content"), doc.url);
    const summary = juziText($(".text-open").first().text(), 65536);
    const remarks = juziText(info.find(".slide-info-remarks").first().text(), 1024);
    return { id: req.id, title: title, kind: groups.some(function(g) { return g.episodes.length > 1; }) ? "series" : "unknown",
      externalUrl: doc.url, groups: groups,
      ...(poster ? { poster: poster } : {}), ...(remarks ? { subtitle: remarks } : {}),
      ...(summary ? { summary: summary } : {}) };
  },
  async play(ctx, req) {
    const cfg = juziConfig(ctx);
    const parts = [req.contentId, req.groupId, req.episodeId];
    if (!parts.every(function (value) { return typeof value === "string" && JUZI_ID.test(value); })) {
      ctx.fail("NOT_FOUND", "选集已失效，请重新打开详情", { stage: "play_page" });
    }
    const path = "/bangumi/" + parts.join("-") + "/";
    const doc = await juziDocument(ctx, cfg, path, "play_page");
    const player = juziPlayerData(doc.$);
    if (!player) ctx.fail("INVALID_RESPONSE", "播放页没有返回有效的播放器数据", { stage: "play_page" });
    if ([player.id, player.sid, player.nid].some(function(value, i) { return String(value) !== parts[i]; })) {
      ctx.fail("NOT_FOUND", "播放页与所选集数不一致", { stage: "play_page" });
    }
    if (player.flag !== "play" || Number(player.points) !== 0 || Number(player.trysee) !== 0 ||
        player.vip === true || player.isVip === true) {
      ctx.fail("AUTH_REQUIRED", "原网页未开放这一集的完整播放，可在详情打开原网页", { stage: "play_page" });
    }
    const direct = juziDecodedMedia(ctx, player, doc.url);
    if (direct) return { sources: [juziSource(ctx, direct, doc.url, 0)] };
    const parsed = await juziPublishedParser(ctx, cfg, doc, player);
    return { sources: parsed.media.map(function (x, i) { return juziSource(ctx, x, parsed.referrer, i, parsed.userAgent); }) };
  }
});

function juziText(value, limit) {
  return String(value == null ? "" : value).replace(/[\s\u200b\ufeff]+/g, " ").trim().slice(0, limit);
}
function juziSearchText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\u200b\ufeff]+/g, "");
}
function juziOrigin(ctx, url) {
  try { return ctx.url.origin(url); } catch (_) { return ""; }
}
function juziAbsolute(ctx, raw, base) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8192 || /[\x00-\x1f\x7f]/.test(raw)) return "";
  try {
    const url = ctx.url.resolve(raw.trim(), base);
    return url.length <= 8192 && /^https?:\/\/(?![^/?#]*@)[^/?#]+/i.test(url) ? url : "";
  } catch (_) { return ""; }
}
function juziConfig(ctx) {
  const cfg = ctx.settings || {};
  const site = juziAbsolute(ctx, cfg.site || JUZI_SITE, JUZI_SITE);
  const origin = juziOrigin(ctx, site);
  if (!origin || !/^https?:\/\//i.test(origin)) ctx.fail("CONFIG_REQUIRED", "请填写有效的橘子动漫站点地址", { fields: ["site"] });
  return { origin: origin, root: origin + "/", timeoutMs: (typeof cfg.timeout === "number" ? cfg.timeout : 20) * 1000 };
}
function juziPath(ctx, href, origin) {
  if (!href || juziOrigin(ctx, href) !== origin) return "";
  return href.slice(origin.length).split(/[?#]/, 1)[0] || "/";
}
function juziSamePath(ctx, url, origin, path) {
  const actual = juziPath(ctx, url, origin);
  return !!actual && actual.replace(/\/$/, "") === path.replace(/\/$/, "");
}
function juziDetails(stage, status, recoverable) {
  return { stage: stage, ...(status ? { httpStatus: status } : {}), ...(recoverable == null ? {} : { recoverable: recoverable }) };
}
function juziChallenge(res, head) {
  return /\bchallenge\b/i.test(String((res.headers || {})["cf-mitigated"] || "")) ||
    /cdn-cgi\/challenge-platform|cf-chl-|<title\b[^>]*>\s*(?:Just a moment\b|Security Checkpoint\b|Age verification\b|人机验证|年龄验证)/i.test(head) ||
    /<(?:form|div)\b[^>]*(?:id\s*=\s*["']challenge-form["']|\bdata-age-(?:gate|verification)\b)/i.test(head);
}
async function juziGet(ctx, cfg, url, stage, headers) {
  ctx.signal.throwIfAborted();
  let res;
  try {
    res = await ctx.http.get(url, { responseType: "text", timeoutMs: cfg.timeoutMs, maxResponseBytes: 2 * 1024 * 1024,
      headers: headers || { Accept: "text/html, application/xhtml+xml, */*;q=0.1", Referer: cfg.root } });
  } catch (error) {
    if (ctx.signal.aborted || error && error.code === "CANCELLED") throw error;
    ctx.fail("NETWORK", "网络请求失败，请稍后重试", juziDetails(stage, 0, true));
  }
  const status = res.status;
  const text = typeof res.data === "string" ? res.data.replace(/^\ufeff/, "") : "";
  if (status === 429) {
    const retry = Math.min(3600, Number((res.headers || {})["retry-after"] || 0));
    ctx.fail("RATE_LIMITED", "访问频率受限，请稍后再试", {
      ...juziDetails(stage, status, true), ...(Number.isInteger(retry) && retry > 0 ? { retryAfterSeconds: retry } : {})
    });
  }
  if (juziChallenge(res, text.slice(0, 32768))) ctx.fail("INTERACTION_REQUIRED", "网站要求在原网页完成验证", juziDetails(stage, status, false));
  if (status === 401 || status === 403) ctx.fail("AUTH_REQUIRED", "服务器拒绝当前访问，可从详情打开原网页", juziDetails(stage, status, false));
  if (status === 404 || status === 410) ctx.fail("NOT_FOUND", "网站页面不存在或已下架", juziDetails(stage, status, false));
  if (status < 200 || status >= 300) ctx.fail("NETWORK", "网站响应异常（HTTP " + status + "）", juziDetails(stage, status, true));
  return { url: res.url || url, text: text };
}
async function juziDocument(ctx, cfg, path, stage) {
  const requested = ctx.url.resolve(path, cfg.root);
  const page = await juziGet(ctx, cfg, requested, stage);
  if (!juziSamePath(ctx, page.url, cfg.origin, path) || !page.text.trimStart().startsWith("<")) {
    ctx.fail("INVALID_RESPONSE", "服务器未返回预期的站点页面", { stage: stage });
  }
  const $ = ctx.html.load(page.text);
  $("template").remove();
  return { $: $, url: page.url };
}
function juziPicture(ctx, image, base) {
  for (const attr of ["data-src", "data-original", "src"]) {
    const url = juziAbsolute(ctx, image.attr(attr), base);
    if (url) return url;
  }
  return "";
}
function juziCard(ctx, cfg, base, label, href, picture) {
  const externalUrl = juziAbsolute(ctx, href, base);
  const match = JUZI_DETAIL.exec(juziPath(ctx, externalUrl, cfg.origin));
  const title = juziText(label, 240);
  if (!match || !title) return null;
  return { id: match[1], title: title, kind: "unknown", externalUrl: cfg.origin + "/media/" + match[1] + "/", ...(picture ? { poster: picture } : {}) };
}
function juziDistinct(cards) {
  const seen = new Set();
  return cards.filter(function(x) { if (!x || seen.has(x.id)) return false; seen.add(x.id); return true; });
}
function juziTiles(ctx, cfg, doc, nodes) {
  const $ = doc.$, result = [];
  nodes.each(function(_, node) {
    const box = $(node), label = box.find("a.time-title[href]").first(), cover = box.find("a.public-list-exp[href]").first();
    const img = cover.find("img").first();
    const card = juziCard(ctx, cfg, doc.url, label.text() || label.attr("title") || cover.attr("title") || img.attr("alt"),
      label.attr("href") || cover.attr("href"), juziPicture(ctx, img, doc.url));
    if (card && result.length < 1000) result.push(card);
  });
  return juziDistinct(result);
}
async function juziCatalog(ctx, cfg, ranking, refresh) {
  const key = cfg.origin + (ranking ? "|rank" : "|home");
  if (refresh) juziCache.delete(key);
  const cached = juziCache.get(key);
  if (cached && cached.until > Date.now()) return cached.value;
  juziCache.delete(key);
  const doc = await juziDocument(ctx, cfg, ranking ? "/label/rank/" : "/", "list");
  const $ = doc.$, result = {};
  if (ranking) {
    const cards = [];
    $("a.vod-rank-vod[href]").each(function (_, element) {
      const a = $(element), img = a.find("img").first();
      const card = juziCard(ctx, cfg, doc.url, a.find(".vod-rank-title").first().text() || img.attr("alt"),
        a.attr("href"), juziPicture(ctx, img, doc.url));
      if (card && cards.length < 1000) cards.push(card);
    });
    result.rank = juziDistinct(cards);
  } else {
    result.home = juziTiles(ctx, cfg, doc, $(".public-list-box"));
    $("div.title").each(function (_, element) {
      const section = $(element), heading = juziText(section.find("h1,h2,h3,h4,.title-left").first().text(), 100);
      const option = JUZI_SECTIONS.find(function (x) { return x.match && x.match.test(heading); });
      if (!option || result[option.value]) return;
      const sibling = section.next(), cards = juziTiles(ctx, cfg, doc, sibling.find(".public-list-box"));
      if (cards.length) result[option.value] = cards;
    });
  }
  if (!(ranking ? result.rank : result.home).length) ctx.fail("INVALID_RESPONSE", "网页上没有匹配到橘子动漫的公开目录", { stage: "list" });
  if (juziCache.size >= 8) juziCache.delete(juziCache.keys().next().value);
  juziCache.set(key, { until: Date.now() + 180000, value: result });
  return result;
}
function juziPage(ctx, items, req) {
  if (req.cursor !== null && (typeof req.cursor !== "string" || !/^[1-9]\d{0,3}$/.test(req.cursor))) {
    ctx.fail("INVALID_RESPONSE", "分页已过期，请回到第一页", { stage: "list" });
  }
  const offset = req.cursor === null ? 0 : Number(req.cursor);
  const size = Math.max(1, Math.min(60, Math.trunc(req.limit || 30)));
  return { items: items.slice(offset, offset + size), nextCursor: offset + size < items.length ? String(offset + size) : null };
}
function juziEpisodes(ctx, doc, cfg, id) {
  const $ = doc.$, groups = [], seen = new Set();
  const tabs = $(".anthology-tab .swiper-slide").toArray();
  $(".anthology-list-box .anthology-list-play").each(function (index, list) {
    if (groups.length >= 32) return false;
    const tab = $(tabs[index]).clone(); tab.find(".badge,i,svg").remove();
    const name = juziText(tab.text(), 240);
    if (/已下线|已下線|不可用|维护中|維護中/.test(name)) return;
    const candidates = new Map();
    $(list).find("a[href]").each(function (_, element) {
      const link = $(element), href = juziAbsolute(ctx, link.attr("href"), doc.url);
      const route = JUZI_EPISODE.exec(juziPath(ctx, href, cfg.origin));
      if (!route || route[1] !== id || seen.has(route[2])) return;
      let items = candidates.get(route[2]);
      if (!items) { items = new Map(); candidates.set(route[2], items); }
      if (items.size < 1000 && !items.has(route[3])) items.set(route[3], {
        id: route[3], name: juziText(link.text() || link.attr("title"), 240) || "第 " + route[3] + " 集"
      });
    });
    for (const [sid, episodes] of candidates) {
      if (!episodes.size || groups.length >= 32) continue;
      seen.add(sid); groups.push({ id: sid, name: name || "线路 " + sid, episodes: Array.from(episodes.values()) });
    }
  });
  return groups;
}

// Only extract explicitly assigned JSON objects; never evaluate an upstream JavaScript asset.
function juziJsonObject(text, pattern) {
  const match = pattern.exec(text);
  if (!match) return null;
  const start = text.indexOf("{", match.index);
  if (start < 0) return null;
  let quote = false, escaped = false, depth = 0;
  for (let i = start; i < text.length && i - start < 262144; i++) {
    const char = text.charAt(i);
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = false;
    } else if (char === '"') quote = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try { return JSON.parse(text.slice(start, i + 1)); } catch (_) { return null; }
    }
  }
  return null;
}
function juziPlayerData($) {
  let value = null;
  $("script:not([src])").each(function (_, element) {
    value = juziJsonObject($(element).html() || "", /\bplayer_aaaa\s*=\s*\{/);
    if (value) return false;
  });
  return value;
}
function juziMime(url) {
  const path = String(url || "").split(/[?#]/, 1)[0];
  if (/\.m3u8$/i.test(path)) return "application/vnd.apple.mpegurl";
  if (/\.(?:mp4|m4v)$/i.test(path)) return "video/mp4";
  if (/\.mpd$/i.test(path)) return "application/dash+xml";
  if (/\.webm$/i.test(path)) return "video/webm";
  return "";
}
function juziMedia(ctx, raw, base) {
  // Opaque player arguments are not relative media URLs.
  if (typeof raw !== "string" || !/^(?:https?:\/\/|\/|\.\.?\/)/i.test(raw.trim())) return null;
  const url = juziAbsolute(ctx, raw, base), mime = juziMime(url);
  return mime ? { url: url, mime: mime } : null;
}
function juziDecodedMedia(ctx, p, pageUrl) {
  if (typeof p.url !== "string" || p.url.length > 8192) return null;
  const mode = Number(p.encrypt || 0);
  try {
    if (mode === 0) return juziMedia(ctx, p.url, pageUrl);
    if (mode === 1) return juziMedia(ctx, decodeURIComponent(p.url), pageUrl);
    // Standard MacCMS Base64 is accepted only if it yields an ordinary media URL.
    if (mode === 2) return juziMedia(ctx, decodeURIComponent(atob(decodeURIComponent(p.url))), pageUrl);
  } catch (_) { /* An opaque official-player argument is handled by the public parser. */ }
  return null;
}
async function juziPublishedParser(ctx, cfg, doc, p) {
  const $ = doc.$;
  let configUrl = "";
  $("script[src]").each(function (_, el) {
    const url = juziAbsolute(ctx, $(el).attr("src"), doc.url);
    if (juziPath(ctx, url, cfg.origin) === "/static/js/playerconfig.js") { configUrl = url; return false; }
  });
  if (!configUrl || !/^[A-Za-z0-9_]{1,20}$/.test(String(p.from || "")) || typeof p.url !== "string" ||
      !/^[A-Za-z0-9_%+.=/-]{8,4096}$/.test(p.url)) {
    ctx.fail("UNSUPPORTED", "原站播放器没有公布可读取的媒体地址，可从详情打开原网页", { stage: "parser" });
  }
  const response = await juziGet(ctx, cfg, configUrl, "player_config", { Referer: cfg.root, Accept: "application/javascript, text/plain" });
  if (juziOrigin(ctx, response.url) !== cfg.origin) ctx.fail("INVALID_RESPONSE", "播放器配置来源已变化", { stage: "player_config" });
  const map = juziJsonObject(response.text, /\bMacPlayerConfig\s*\.\s*player_list\s*=\s*\{/);
  const row = map && Object.prototype.hasOwnProperty.call(map, p.from) ? map[p.from] : null;
  const base = row && Number(row.ps) === 1 && typeof row.parse === "string" && /[?&]url=$/.test(row.parse) ? row.parse : "";
  const url = base && juziAbsolute(ctx, base + p.url, doc.url);
  const origin = juziOrigin(ctx, url);
  if (!url || !origin || (!origin.startsWith("https://") && origin !== cfg.origin)) {
    ctx.fail("UNSUPPORTED", "该线路没有可用的公开播放器入口，可从详情打开原网页", { stage: "parser" });
  }
  const resolved = await juziGet(ctx, cfg, url, "parser");
  if (juziOrigin(ctx, resolved.url) !== origin) ctx.fail("INVALID_RESPONSE", "播放器跳转到了未声明的来源", { stage: "parser" });
  const parser = ctx.html.load(resolved.text);
  parser("template").remove();
  const media = [], seen = new Set();
  parser("video[src], video source[src]").each(function (_, el) {
    const item = juziMedia(ctx, parser(el).attr("src"), resolved.url);
    if (item && !seen.has(item.url) && media.length < 8) { seen.add(item.url); media.push(item); }
  });
  if (media.length) return { media: media, referrer: origin + "/" };
  return juziRunPublicPlayer(ctx, cfg, resolved.url, origin, parser);
}

// Let the site's own, unmodified public player run in the host's isolated webpage session.
// Read only its actual video element; do not inspect keys, reproduce signatures, or change browser state.
function juziPublicVideo() {
  const owned = document.querySelectorAll("video");
  const sources = [], known = new Set();
  function add(text, type) {
    try {
      const url = new URL(text, document.baseURI), path = url.pathname.toLowerCase();
      if (url.protocol !== "https:" || url.username || url.password || url.href.length > 8192 || known.has(url.href) || sources.length >= 8) return;
      const mime = path.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" :
        /\.(?:mp4|m4v)$/.test(path) ? "video/mp4" : path.endsWith(".webm") ? "video/webm" :
        /^(?:video\/mp4|video\/webm|application\/vnd.apple.mpegurl)$/.test(type || "") ? type : "";
      if (!mime && !path.endsWith(".mknvideo")) return;
      known.add(url.href); sources.push({ url: url.href, ...(mime ? { mime: mime } : {}) });
    } catch (_) { /* Do not treat a blob, page URL or opaque argument as media. */ }
  }
  for (const video of owned) {
    if (video.mediaKeys) continue;
    const src = video.currentSrc || video.getAttribute("src");
    if (src) add(src, "");
    for (const node of video.querySelectorAll("source[src]")) add(node.getAttribute("src"), node.getAttribute("type") || "");
  }
  return sources.length ? { sources: sources } : null;
}
function juziPublicPlayerFailure() {
  if (document.querySelector("#challenge-form, .cf-turnstile, [data-age-verification], [data-age-gate]")) {
    return { code: "INTERACTION_REQUIRED", message: "播放器要求在原网页完成验证" };
  }
  const text = (document.body && document.body.innerText || "").slice(0, 4096);
  if (/需要登录|会员专享|請先登入|请先登录|Access Denied|Forbidden/i.test(text)) return { code: "AUTH_REQUIRED", message: "播放器拒绝当前访问" };
  if (Array.from(document.querySelectorAll("video")).some(function (v) { return !!v.mediaKeys; })) {
    return { code: "UNSUPPORTED", message: "播放器需要受保护的媒体会话，请打开原网页" };
  }
  return false;
}
async function juziRunPublicPlayer(ctx, cfg, url, origin, parser) {
  const caps = ctx.capabilities || {};
  if (!caps.browserSession || !caps.browserMedia || !caps.browserHeaders || !caps.browserHtmlCheck ||
      !origin.startsWith("https://") || !cfg.origin.startsWith("https://") || !parser("#loading").length) {
    ctx.fail("UNSUPPORTED", "该线路需要支持网页媒体读取的 WeBox，也可从详情打开原网页", { stage: "parser_browser" });
  }
  const navigation = Array.from(new Set([origin, cfg.origin]));
  const resources = new Set(navigation);
  parser("script[src], link[rel=stylesheet][href]").each(function (_, node) {
    if (resources.size >= 16) return false;
    const tag = parser(node);
    const href = juziAbsolute(ctx, tag.attr("src") || tag.attr("href"), url);
    const actual = juziOrigin(ctx, href);
    if (actual.startsWith("https://")) resources.add(actual);
  });
  const mediaExpression = "(" + juziPublicVideo.toString() + ")()";
  const result = await ctx.browser.run({
    url: url, navigationOrigins: navigation, resourceOrigins: Array.from(resources), timeoutMs: 30000,
    headers: { Referer: cfg.root }, steps: [],
    success: { expression: "Boolean(" + mediaExpression + ")" },
    failure: { expression: "(" + juziPublicPlayerFailure.toString() + ")()" },
    capture: { expression: mediaExpression },
    check: { url: url, selector: "#loading", rejectSelector: "#challenge-form, .cf-turnstile, [data-age-verification], [data-age-gate]" }
  });
  ctx.signal.throwIfAborted();
  const media = [];
  let probes = 0;
  for (const item of result && result.media && result.media.sources || []) {
    const resolved = juziAbsolute(ctx, item.url, url);
    if (!resolved.startsWith("https://")) continue;
    let mime = juziMime(resolved) || item.mime;
    if (!mime && /\.mknvideo$/i.test(resolved.split(/[?#]/, 1)[0]) && probes++ < 2) {
      mime = await juziProbeVideo(ctx, cfg, resolved, origin + "/", result.userAgent);
    }
    if (/^(?:video\/(?:mp4|webm)|application\/vnd.apple.mpegurl)$/i.test(mime || "")) media.push({ url: resolved, mime: mime });
  }
  if (!media.length) ctx.fail("INVALID_RESPONSE", "原站网页没有提供可用的播放地址", { stage: "parser_browser" });
  return { media: media, referrer: origin + "/", userAgent: result.userAgent };
}
// The public player uses a custom suffix and an octet-stream response for MP4.
// Check at most a small prefix rather than treating the suffix as proof or reading the whole file.
async function juziProbeVideo(ctx, cfg, url, referrer, userAgent) {
  const stage = "media_probe";
  const headers = juziSource(ctx, { url: url, mime: "" }, referrer, 0, userAgent).headers;
  headers.Range = "bytes=0-511";
  ctx.signal.throwIfAborted();
  let res;
  try {
    res = await ctx.http.get(url, { headers: headers, responseType: "base64", maxResponseBytes: 2048,
      timeoutMs: Math.min(14000, cfg.timeoutMs) });
  } catch (error) {
    if (ctx.signal.aborted || error && error.code === "CANCELLED") throw error;
    ctx.fail("NETWORK", "媒体服务器没有返回可读取的视频头部", { stage: stage, recoverable: true });
  }
  if (res.status === 401 || res.status === 403) ctx.fail("AUTH_REQUIRED", "媒体服务器拒绝当前访问，请打开原网页", juziDetails(stage, res.status, false));
  if (res.status === 429) ctx.fail("RATE_LIMITED", "媒体服务器限制请求频率，请稍后再试", juziDetails(stage, res.status, true));
  if (!String(res.url || url).startsWith("https://") || (res.status !== 200 && res.status !== 206) ||
      (res.status === 206 && !/^bytes\s+0-/i.test(String((res.headers || {})["content-range"] || "")))) {
    ctx.fail("INVALID_RESPONSE", "媒体服务器没有返回有效的首段字节", juziDetails(stage, res.status, true));
  }
  let bytes = "";
  try { bytes = atob(res.data || ""); } catch (_) { /* Unexpected transport payload. */ }
  if (bytes.length >= 12 && bytes.slice(4, 8) === "ftyp") return "video/mp4";
  if (bytes.replace(/^\xEF\xBB\xBF/, "").trimStart().startsWith("#EXTM3U")) return "application/vnd.apple.mpegurl";
  ctx.fail("INVALID_RESPONSE", "没有从原站播放器返回的内容中识别出视频格式", juziDetails(stage, res.status, true));
}
function juziSource(ctx, item, documentUrl, index, userAgent) {
  const origin = juziOrigin(ctx, documentUrl), mediaOrigin = juziOrigin(ctx, item.url);
  const headers = {};
  if (typeof userAgent === "string" && userAgent.length <= 1024 && /^[\x20-\x7e]+$/.test(userAgent)) headers["User-Agent"] = userAgent;
  if (origin && !(origin.startsWith("https:") && mediaOrigin.startsWith("http:"))) {
    headers.Referer = mediaOrigin === origin ? documentUrl.split(/[?#]/, 1)[0] : origin + "/";
    headers.Origin = origin;
  }
  return { id: "media-" + (index + 1), name: index === 0 ? "原站线路" : "备用 " + (index + 1),
    url: item.url, mime: item.mime, headers: headers, downloadable: item.mime !== "application/dash+xml" };
}
