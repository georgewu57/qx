const OLE_SITE = "https://www.olehdtv.com";
const OLE_VOD = "/index.php/vod";
const OLE_CATEGORIES = [
  {label: "推荐", value: "featured"},
  {label: "最近更新", value: "recent"},
  {label: "电影", value: "1", kind: "movie"},
  {label: "连续剧", value: "2", kind: "series"},
  {label: "综艺", value: "3", kind: "series"},
  {label: "动漫", value: "4", kind: "series"},
  {label: "国产剧", value: "202", kind: "series", home: false},
  {label: "欧美剧", value: "201", kind: "series", home: false},
  {label: "港台剧", value: "203", kind: "series", home: false},
  {label: "日韩剧", value: "204", kind: "series", home: false},
  {label: "短剧", value: "1207", kind: "series"}
];
const OLE_ID = /^[1-9]\d{0,15}$/;
const OLE_DETAIL_PATH = /^\/index\.php\/vod\/detail\/id\/([1-9]\d{0,15})\.html$/;
const OLE_PLAY_PATH = /^\/index\.php\/vod\/play\/id\/([1-9]\d{0,15})\/sid\/([1-9]\d{0,15})\/nid\/([1-9]\d{0,15})\.html$/;

WeBox.define({
  api: "1.2",
  id: "com.olehdtv.webox",
  name: "欧乐影院",
  version: "1.0.1",
  icon: "https://static.olelive.com/upload/site/20201117-1/902e3851b6695ac661422b45483d694a.png",
  allowHttp: false,
  requires: ["html"],
  cache: {list: 120, detail: 60, filters: 3600},

  async filters() {
    return [{
      key: "category", label: "分类", type: "select", default: "featured",
      options: OLE_CATEGORIES.map(({label, value, home = true}) => ({label, value, home}))
    }];
  },

  async list(ctx, req) {
    const value = req.filters?.category || "featured";
    const category = OLE_CATEGORIES.find(option => option.value === value);
    if (!category) ctx.fail("NOT_FOUND", "该分类不存在");
    if (!category.kind) {
      if (req.cursor != null) ctx.fail("INVALID_RESPONSE", "该栏目没有下一页");
      const {$, url} = await oleRead(ctx, "/");
      const picks = value === "featured" ? oleCards(ctx, $, $("a.wbalist_thumb[href]"), url) : [];
      const items = picks.length ? picks : oleRecent(ctx, $, url);
      if (!items.length) ctx.fail("INVALID_RESPONSE", "未找到欧乐影院首页影片");
      return {items, nextCursor: null};
    }

    const page = olePage(ctx, req.cursor);
    const prefix = `${OLE_VOD}/show/id/${value}`;
    const {$, url} = await oleRead(ctx, page === 1 ? `${prefix}.html` : `${prefix}/page/${page}.html`);
    const list = $("#show_page ul.vodlist");
    if (!list.length) ctx.fail("INVALID_RESPONSE", "未找到欧乐影院分类列表");
    const items = oleCards(ctx, $, list.find("a.vodlist_thumb[href]"), url, category.kind);
    const next = oleNextPath(ctx, $, $("#show_page ul.page"), url);
    return {items, nextCursor: next === `${prefix}/page/${page + 1}.html` ? String(page + 1) : null};
  },

  async search(ctx, req) {
    const wd = String(req.query || "").trim();
    if (!wd) return {items: [], nextCursor: null};
    const page = olePage(ctx, req.cursor);
    const {$, url} = await oleRead(ctx, `${OLE_VOD}/search.html`, page === 1 ? {wd} : {wd, page: String(page)});
    const list = $(".search_box ul.vodlist");
    if (!list.length) ctx.fail("INVALID_RESPONSE", "未找到欧乐影院搜索结果");
    const items = oleCards(ctx, $, list.find("a.vodlist_thumb[href]"), url);
    const next = oleNextPath(ctx, $, $(".search_box ul.page"), url);
    const match = /^\/index\.php\/vod\/search\/page\/([1-9]\d{0,5})\/wd\/[^/]+\.html$/.exec(next);
    return {items, nextCursor: Number(match?.[1]) === page + 1 ? match[1] : null};
  },

  async detail(ctx, req) {
    const id = oleValidateId(ctx, req.id);
    const {$, url} = await oleRead(ctx, `${OLE_VOD}/detail/id/${id}.html`);
    const cover = $(".content_thumb a.vodlist_thumb").first();
    const title = oleText(cover.attr("title")) || oleNodeText($(".content_detail h2.title").first());
    if (!title) ctx.fail("INVALID_RESPONSE", "站点未返回影片详情");
    const groups = oleGroups(ctx, $, id, url);
    const status = oleText($(".content_detail .data_style").first().text());
    let kind = oleKind("", status);
    if (groups.some(group => /直播/.test(group.name))) kind = "live";
    else if (groups.some(group => group.episodes.length > 1 ||
      group.episodes.some(episode => oleKind("", episode.name) === "series"))) kind = "series";
    else if (kind === "unknown" && groups.length) kind = "movie";
    const result = {id, title: title.slice(0, 240), kind, groups};
    const poster = olePoster(ctx, cover, url);
    const summary = oleText($(".content_desc.full_text > span").first().text() ||
      $(".content_desc.context > span").first().text());
    if (poster) result.poster = poster;
    if (summary) result.summary = summary.slice(0, 65536);
    return result;
  },

  async play(ctx, req) {
    if (req.purpose === "download") ctx.fail("UNSUPPORTED", "欧乐影院脚本仅支持在线播放");
    const id = oleValidateId(ctx, req.contentId);
    const sid = oleValidateId(ctx, req.groupId);
    const nid = oleValidateId(ctx, req.episodeId);
    const {$, url} = await oleRead(ctx, `${OLE_VOD}/play/id/${id}/sid/${sid}/nid/${nid}.html`);
    const player = olePlayer($);
    if (!player) ctx.fail("INVALID_RESPONSE", "站点未返回有效的播放器数据");
    if ((player.id != null && String(player.id) !== id) ||
        (player.sid != null && String(player.sid) !== sid) ||
        (player.nid != null && String(player.nid) !== nid)) {
      ctx.fail("NOT_FOUND", "选集已变化，请重新打开详情");
    }
    if (Number(player.points) > 0 || Number(player.trysee) > 0) {
      ctx.fail("AUTH_REQUIRED", "该线路需要在欧乐影院网站开通播放权限");
    }
    const media = oleUrl(ctx, oleMediaValue(ctx, player), url);
    const path = media.split(/[?#]/)[0];
    const mime = /\.m3u8$/i.test(path) ? "application/vnd.apple.mpegurl" :
      /\.mp4$/i.test(path) ? "video/mp4" : "";
    if (!mime) ctx.fail("UNSUPPORTED", "该线路未提供 WeBox 支持的直连视频");
    return {sources: [{
      id: "main", name: "欧乐影院 · 原站线路", url: media, mime,
      headers: {Referer: OLE_SITE + "/", Origin: OLE_SITE}, downloadable: false
    }]};
  }
});

async function oleRead(ctx, path, query) {
  ctx.signal.throwIfAborted();
  const response = await ctx.http.get(OLE_SITE + path, {
    ...(query ? {query} : {}), responseType: "text", timeoutMs: 15000
  });
  ctx.signal.throwIfAborted();
  if (response.status === 404) ctx.fail("NOT_FOUND", "欧乐影院页面不存在");
  if (response.status === 401 || response.status === 403) ctx.fail("AUTH_REQUIRED", "欧乐影院拒绝访问，请在浏览器中确认是否可打开");
  if (response.status === 429) ctx.fail("RATE_LIMITED", "欧乐影院请求过于频繁，请稍后重试");
  if (response.status < 200 || response.status >= 300) ctx.fail("NETWORK", `欧乐影院请求失败（${response.status}）`);
  if (oleSitePath(ctx, response.url, OLE_SITE) !== path ||
      typeof response.data !== "string" || !response.data.trim()) {
    ctx.fail("INVALID_RESPONSE", "欧乐影院未返回预期页面");
  }
  const $ = ctx.html.load(response.data);
  if (/^系统提示/.test($("title").text()) && /登录|会员|权限/.test($("body").text())) {
    ctx.fail("AUTH_REQUIRED", "该页面需要在欧乐影院网站登录或开通权限");
  }
  return {$, url: response.url};
}

function oleText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function oleNodeText(node) {
  const copy = node.clone();
  copy.find("script, style, i.iconfont").remove();
  return oleText(copy.text());
}

function oleUrl(ctx, raw, base) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || /[\x00-\x20\x7f\\]/.test(value)) return "";
  try {
    const url = ctx.url.resolve(value, base);
    return /^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url) ? url : "";
  } catch (_) {
    return "";
  }
}

function oleSitePath(ctx, raw, base) {
  const url = oleUrl(ctx, raw, base);
  return url.startsWith(OLE_SITE + "/") ? url.slice(OLE_SITE.length).split(/[?#]/)[0] : "";
}

function oleValidateId(ctx, id) {
  if (typeof id !== "string" || !OLE_ID.test(id)) ctx.fail("NOT_FOUND", "影片或选集标识无效");
  return id;
}

function olePage(ctx, cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== "string" || !/^[1-9]\d{0,5}$/.test(cursor)) {
    ctx.fail("INVALID_RESPONSE", "分页游标无效，请刷新列表");
  }
  return Number(cursor);
}

function oleNextPath(ctx, $, pager, url) {
  const link = pager.find("a[href]").filter((_, node) => /^下一[页頁]$/.test(oleText($(node).text()))).first();
  return oleSitePath(ctx, link.attr("href"), url);
}

function oleKind(label, status) {
  if (/直播/.test(label) || /^(?:直播中|正在直播)$/.test(status)) return "live";
  if (/剧|综艺|动漫|动画/.test(label) || /(?:第[\d一二三四五六七八九十]+[集期季]|\d+集全|全\d+集)/.test(status)) return "series";
  if (/电影|片$/.test(label) || /^(?:正片|高清播放)$/.test(status)) return "movie";
  return "unknown";
}

function olePoster(ctx, card, url) {
  const styleUrl = /background-image\s*:\s*url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/i.exec(card.attr("style") || "")?.[1];
  const img = card.find("img").first();
  for (const raw of [card.attr("data-original"), card.attr("data-src"), img.attr("data-original"), img.attr("src"), styleUrl]) {
    const poster = oleUrl(ctx, raw, url);
    if (poster) return poster;
  }
  return "";
}

function oleCards(ctx, $, cards, url, knownKind) {
  const seen = new Set();
  const items = [];
  cards.each((_, node) => {
    const card = $(node);
    const id = OLE_DETAIL_PATH.exec(oleSitePath(ctx, card.attr("href"), url))?.[1];
    if (!id || seen.has(id)) return;
    const title = oleText(card.attr("title")) || oleNodeText(card.find(".vodlist_title").first());
    if (!title) return;
    const row = card.closest("li");
    const status = oleText(card.find("span.pic_text").first().text() ||
      card.find(".vodlist_top:not(.vodlist_topss) .voddate").first().text());
    const kind = knownKind || oleKind(oleText(row.find(".info_right").first().text()), status);
    const item = {id, title: title.slice(0, 240), kind};
    const poster = olePoster(ctx, card, url);
    const score = oleText(card.find(".text_dy").first().text());
    if (poster) item.poster = poster;
    if (status) item.subtitle = status.slice(0, 1024);
    if (/^\d+(?:\.\d+)?$/.test(score) && Number(score) <= 10) {
      item.rating = {value: Number(score), scale: 10, label: "评分"};
    }
    seen.add(id);
    items.push(item);
  });
  return items;
}

function oleRecent(ctx, $, url) {
  const panels = $(".vod_row.tit_up .pannel").toArray();
  const items = [];
  const seen = new Set();
  for (const panel of panels) {
    const root = $(panel);
    const label = oleNodeText(root.find(".pannel_head h2.title").first());
    const category = OLE_CATEGORIES.find(entry => /^[1-4]$/.test(entry.value) && entry.label === label);
    if (!category) continue;
    const rows = oleCards(ctx, $, root.find("a.vodlist_thumb[href]"), url, category.kind);
    for (const row of rows.slice(0, 8)) {
      if (seen.has(row.id)) continue;
      items.push(row);
      seen.add(row.id);
    }
  }
  return items;
}

function oleGroups(ctx, $, id, url) {
  const groups = new Map();
  // The page duplicates the compact/full playlists and also renders separate VIP-only links.
  $("ul.content_playlist a[href]").each((_, node) => {
    const link = $(node);
    const match = OLE_PLAY_PATH.exec(oleSitePath(ctx, link.attr("href"), url));
    const title = oleNodeText(link);
    if (!match || match[1] !== id || !title) return;
    const [, , sid, nid] = match;
    if (!groups.has(sid)) groups.set(sid, new Map());
    const episodes = groups.get(sid);
    if (!episodes.has(nid)) episodes.set(nid, {id: nid, name: title.slice(0, 240)});
  });
  const tabs = $(".play_source_tab:not(#NumTabv) a");
  return [...groups].map(([sid, list]) => ({
    id: sid,
    name: (oleNodeText(tabs.eq(Number(sid) - 1)) || (groups.size === 1 ? "欧乐官方播放器" : `线路 ${sid}`)).slice(0, 240),
    episodes: [...list.values()]
  }));
}

function olePlayer($) {
  for (const node of $("script:not([src])").toArray()) {
    const match = /^\s*(?:(?:var|let|const)\s+)?player_(?:aaaa|data)\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec($(node).text());
    if (!match) continue;
    try {
      return JSON.parse(match[1]);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function oleMediaValue(ctx, player) {
  let value = player.url;
  if (typeof value !== "string" || !value.trim()) ctx.fail("INVALID_RESPONSE", "播放器未提供视频地址");
  const encoding = String(player.encrypt ?? 0);
  if (encoding === "0") return value;
  if (encoding === "2") {
    try {
      value = atob(value);
    } catch (_) {
      ctx.fail("INVALID_RESPONSE", "视频地址编码无效");
    }
  } else if (encoding !== "1") {
    ctx.fail("UNSUPPORTED", "暂不支持该线路的视频地址格式");
  }
  return value.replace(/%u([0-9a-f]{4})|%([0-9a-f]{2})/gi,
    (_, wide, byte) => String.fromCharCode(parseInt(wide || byte, 16)));
}
