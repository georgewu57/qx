const DBKU_SITE = "https://www.dbku.tv";
const DBKU_CATEGORIES = [
  {label: "推荐", value: "featured"},
  {label: "最近更新", value: "recent"},
  {label: "电影", value: "1", kind: "movie"},
  {label: "连续剧", value: "2", kind: "series"},
  {label: "综艺", value: "3", kind: "series"},
  {label: "动漫", value: "4", kind: "series"},
  {label: "陆剧", value: "13", kind: "series", home: false},
  {label: "台泰剧", value: "14", kind: "series", home: false},
  {label: "日韩剧", value: "15", kind: "series", home: false},
  {label: "短剧", value: "21", kind: "series"}
];
const DBKU_DETAIL_PATH = /^\/voddetail\/([1-9]\d*)\.html$/;
const DBKU_PLAY_PATH = /^\/vodplay\/([1-9]\d*)-([1-9]\d*)-([1-9]\d*)\.html$/;
const DBKU_ID = /^[1-9]\d{0,15}$/;

WeBox.define({
  api: "1.2",
  id: "tv.dbku.webox",
  name: "独播库",
  version: "1.0.1",
  icon: DBKU_SITE + "/static/favicon.ico",
  allowHttp: false,
  requires: ["html"],
  cache: {list: 120, detail: 60, filters: 3600},

  async filters() {
    return [{
      key: "category",
      label: "分类",
      type: "select",
      default: "featured",
      options: DBKU_CATEGORIES.map(({label, value, home = true}) => ({label, value, home}))
    }];
  },

  async list(ctx, req) {
    const value = req.filters?.category || "featured";
    const category = DBKU_CATEGORIES.find(option => option.value === value);
    if (!category) ctx.fail("NOT_FOUND", "该分类不存在");

    if (!category.kind) {
      if (req.cursor != null) ctx.fail("INVALID_RESPONSE", "该栏目没有下一页");
      const recent = value === "recent";
      const {$, url} = await dbkuRead(ctx, recent ? "/label/new.html" : "/");
      const lists = recent
        ? $("#content-container .myui-vodlist__media")
        : $("#content-container ul.myui-vodlist").first();
      return {items: dbkuCards(ctx, $, lists, url), nextCursor: null};
    }

    const page = dbkuPageNumber(ctx, req.cursor);
    const path = page === 1 ? `/vodtype/${value}.html` : `/vodshow/${value}--------${page}---.html`;
    const {$, url} = await dbkuRead(ctx, path);
    const items = dbkuCards(ctx, $, $("ul.myui-vodlist"), url, category.kind);
    const next = `/vodshow/${value}--------${page + 1}---.html`;
    const hasNext = $(".myui-page a[href]").toArray().some(node =>
      /^下一[页頁]$/.test(dbkuText($(node).text())) &&
      dbkuSitePath(ctx, $(node).attr("href"), url) === next);
    return {items, nextCursor: hasNext ? String(page + 1) : null};
  },

  async search(ctx, req) {
    const query = String(req.query || "").trim();
    if (!query) return {items: [], nextCursor: null};
    if (req.cursor != null) ctx.fail("INVALID_RESPONSE", "该搜索结果没有下一页");
    const {$, url} = await dbkuRead(ctx, "/vodsearch/-------------.html", {wd: query});
    return {items: dbkuCards(ctx, $, $("#searchList"), url), nextCursor: null};
  },

  async detail(ctx, req) {
    const id = dbkuValidateId(ctx, req.id);
    const {$, url} = await dbkuRead(ctx, `/voddetail/${id}.html`);
    const detail = $(".myui-content__detail").first();
    const title = dbkuText(detail.find("h1").first().text());
    if (!title) ctx.fail("INVALID_RESPONSE", "站点未返回影片详情");

    const groups = dbkuGroups(ctx, $, id, url);
    const categoryLink = detail.find("a[href*='/vodshow/']").first().attr("href");
    const category = /^\/vodshow\/(\d+)-/.exec(dbkuSitePath(ctx, categoryLink, url));
    let kind = DBKU_CATEGORIES.find(option => option.value === category?.[1])?.kind || "unknown";
    if (groups.some(group => group.episodes.length > 1)) kind = "series";

    const result = {id, title: title.slice(0, 240), kind, groups};
    const summary = dbkuText($("#desc .text-collapse .data").first().text() ||
      $("#desc .text-collapse .sketch").first().text());
    const poster = dbkuPoster(ctx, $(".myui-content__thumb a").first(), url);
    if (summary) result.summary = summary.slice(0, 65536);
    if (poster) result.poster = poster;
    return result;
  },

  async play(ctx, req) {
    const id = dbkuValidateId(ctx, req.contentId);
    const sid = dbkuValidateId(ctx, req.groupId);
    const nid = dbkuValidateId(ctx, req.episodeId);
    const {$, url} = await dbkuRead(ctx, `/vodplay/${id}-${sid}-${nid}.html`);
    const player = dbkuPlayer($);
    if (!player) ctx.fail("INVALID_RESPONSE", "站点未返回有效的播放器数据");
    if ((player.id != null && String(player.id) !== id) ||
        (player.sid != null && String(player.sid) !== sid) ||
        (player.nid != null && String(player.nid) !== nid)) {
      ctx.fail("NOT_FOUND", "选集已变化，请重新打开详情");
    }
    if (Number(player.points) > 0) ctx.fail("AUTH_REQUIRED", "该影片需在独播库网站开通播放权限");

    const media = dbkuUrl(ctx, dbkuDecodeMedia(ctx, player), url);
    const mime = dbkuMime(media);
    if (!mime) ctx.fail("UNSUPPORTED", "该线路未提供 WeBox 支持的直连视频");
    return {sources: [{
      id: "main",
      name: "独播库 · 原站线路",
      url: media,
      mime,
      headers: {Referer: DBKU_SITE + "/", Origin: DBKU_SITE},
      downloadable: false
    }]};
  }
});

async function dbkuRead(ctx, path, query) {
  ctx.signal.throwIfAborted();
  const response = await ctx.http.get(DBKU_SITE + path, {
    ...(query ? {query} : {}), responseType: "text", timeoutMs: 15000
  });
  ctx.signal.throwIfAborted();
  if (response.status === 404) ctx.fail("NOT_FOUND", "独播库页面不存在");
  if (response.status === 401 || response.status === 403) ctx.fail("AUTH_REQUIRED", "独播库拒绝访问，请在浏览器中确认是否可打开");
  if (response.status === 429) ctx.fail("RATE_LIMITED", "独播库请求过于频繁，请稍后重试");
  if (response.status < 200 || response.status >= 300) ctx.fail("NETWORK", `独播库请求失败（${response.status}）`);
  if (dbkuSitePath(ctx, response.url, DBKU_SITE) !== path ||
      typeof response.data !== "string" || !response.data.trim()) {
    ctx.fail("INVALID_RESPONSE", "独播库未返回预期页面");
  }
  return {$: ctx.html.load(response.data), url: response.url};
}

function dbkuText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function dbkuUrl(ctx, raw, base) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || /[\x00-\x20\x7f\\]/.test(value)) return "";
  try {
    const url = ctx.url.resolve(value, base);
    return /^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url) ? url : "";
  } catch (_) {
    return "";
  }
}

function dbkuSitePath(ctx, raw, base) {
  const url = dbkuUrl(ctx, raw, base);
  return url.startsWith(DBKU_SITE + "/") ? url.slice(DBKU_SITE.length).split(/[?#]/)[0] : "";
}

function dbkuValidateId(ctx, id) {
  if (typeof id !== "string" || !DBKU_ID.test(id)) ctx.fail("NOT_FOUND", "影片或选集标识无效");
  return id;
}

function dbkuPageNumber(ctx, cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== "string" || !/^[1-9]\d{0,5}$/.test(cursor)) {
    ctx.fail("INVALID_RESPONSE", "分页游标无效，请刷新列表");
  }
  return Number(cursor);
}

function dbkuPoster(ctx, card, url) {
  const img = card.find("img").first();
  for (const node of [card, img]) {
    for (const key of ["data-original", "data-src", "src"]) {
      const poster = dbkuUrl(ctx, node.attr(key), url);
      if (poster && !/\/static\/img\/loading[^/]*$/i.test(poster.split(/[?#]/)[0])) return poster;
    }
  }
  return "";
}

function dbkuCards(ctx, $, lists, url, knownKind) {
  if (!lists.length) ctx.fail("INVALID_RESPONSE", "未找到独播库的影片列表");
  const items = [];
  const seen = new Set();
  const cards = lists.find("a.myui-vodlist__thumb[href]");
  cards.each((_, node) => {
    const card = $(node);
    const id = DBKU_DETAIL_PATH.exec(dbkuSitePath(ctx, card.attr("href"), url))?.[1];
    if (!id || seen.has(id)) return;
    const row = card.closest("li");
    const title = dbkuText(card.attr("title") || row.find("h4 a").first().text());
    if (!title) return;

    const subtitle = dbkuText(card.find(".pic-text").first().text());
    let kind = knownKind;
    if (!kind) {
      const type = row.find(".detail p").toArray().map(p => dbkuText($(p).text()))
        .find(text => /^(?:分类|類型|类型|分類)[：:]/.test(text));
      const match = type && DBKU_CATEGORIES.find(option => option.kind &&
        type.split(/[：:]/, 2)[1].trimStart().startsWith(option.label));
      kind = match?.kind || (/^(?:正片|完结正片)$/.test(subtitle) ? "movie" :
        /(?:集|期)/.test(subtitle) ? "series" : "unknown");
    }

    const item = {id, title: title.slice(0, 240), kind};
    const poster = dbkuPoster(ctx, card, url);
    const score = /^(\d+(?:\.\d+)?)\s*分$/.exec(dbkuText(card.find(".pic-tag .tag").first().text()));
    if (poster) item.poster = poster;
    if (subtitle) item.subtitle = subtitle.slice(0, 1024);
    if (score && Number(score[1]) <= 10) item.rating = {value: Number(score[1]), scale: 10, label: "评分"};
    seen.add(id);
    items.push(item);
  });
  if (cards.length && !items.length) ctx.fail("INVALID_RESPONSE", "独播库影片列表格式已变化");
  return items;
}

function dbkuGroups(ctx, $, id, url) {
  const groups = new Map();
  const tabs = new Map();
  $("a[href^='#playlist']").each((_, node) => {
    const tab = $(node);
    const name = dbkuText(tab.text());
    if (name) tabs.set(tab.attr("href").slice(1), name);
  });

  const addLink = node => {
    const link = $(node);
    const match = DBKU_PLAY_PATH.exec(dbkuSitePath(ctx, link.attr("href"), url));
    if (!match || match[1] !== id) return;
    const [, , sid, nid] = match;
    const name = dbkuText(link.text()) || `第${nid}集`;
    if (!groups.has(sid)) {
      const tabId = link.closest(".tab-pane[id]").attr("id");
      groups.set(sid, {name: tabs.get(tabId), episodes: new Map()});
    }
    const group = groups.get(sid);
    if (!group.episodes.has(nid)) group.episodes.set(nid, {id: nid, name: name.slice(0, 240)});
  };
  $(".myui-content__list a[href]").each((_, node) => addLink(node));
  if (!groups.size) $(".myui-content__operate a[href]").each((_, node) => addLink(node));

  return [...groups].map(([sid, group]) => ({
    id: sid,
    name: (group.name || (groups.size === 1 ? "视频列表" : `线路 ${sid}`)).slice(0, 240),
    episodes: [...group.episodes.values()]
  }));
}

function dbkuPlayer($) {
  for (const element of $("script:not([src])").toArray()) {
    const match = /^\s*(?:(?:var|let|const)\s+)?player_(?:data|aaaa)\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec($(element).text());
    if (!match) continue;
    try {
      return JSON.parse(match[1]);
    } catch (_) {
      return null;
    }
  }
  return null;
}

function dbkuDecodeMedia(ctx, player) {
  let media = player.url;
  if (typeof media !== "string" || !media.trim()) ctx.fail("INVALID_RESPONSE", "播放器未提供视频地址");
  const encoding = String(player.encrypt ?? 0);
  if (encoding === "0") return media;
  if (encoding === "2") {
    try {
      media = atob(media);
    } catch (_) {
      ctx.fail("INVALID_RESPONSE", "视频地址编码无效");
    }
  } else if (encoding !== "1") {
    ctx.fail("UNSUPPORTED", "暂不支持该线路的视频地址格式");
  }
  // 与站点播放器使用的 JavaScript unescape 行为一致。
  return media.replace(/%u([0-9a-f]{4})|%([0-9a-f]{2})/gi,
    (_, wide, byte) => String.fromCharCode(parseInt(wide || byte, 16)));
}

function dbkuMime(url) {
  const path = url.split(/[?#]/)[0];
  if (/\.m3u8$/i.test(path)) return "application/vnd.apple.mpegurl";
  if (/\.mp4$/i.test(path)) return "video/mp4";
  if (/\.mkv$/i.test(path)) return "video/x-matroska";
  return "";
}
