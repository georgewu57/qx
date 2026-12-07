// Destiny TV / tvfans.top. 单文件原生源；只解析数据，不执行网站 JavaScript。
const TVFANS_SITE = "https://www.tvfans.top";
const TVFANS_UA = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const TVFANS_TYPES = [
  { id: "1", name: "电影", children: [["2", "动作片"], ["3", "喜剧片"], ["4", "科幻片"], ["5", "恐怖片"], ["29", "爱情片"], ["30", "剧情片"], ["31", "战争片"], ["32", "纪录片"], ["33", "动画片"]] },
  { id: "6", name: "电视剧", children: [["7", "国产剧"], ["8", "港台剧"], ["9", "日韩剧"], ["10", "欧美剧"], ["26", "海外剧"], ["27", "泰国剧"]] },
  { id: "11", name: "综艺", children: [["12", "大陆综艺"], ["13", "港台综艺"], ["14", "日韩综艺"], ["28", "欧美综艺"]] },
  { id: "15", name: "动漫", children: [["16", "国产动漫"], ["25", "港台动漫"], ["17", "日韩动漫"], ["18", "欧美动漫"], ["24", "海外动漫"]] },
  { id: "34", name: "短剧", children: [["35", "都市脑洞"], ["36", "古装仙侠"], ["37", "反转爽文"], ["38", "重生民国"], ["39", "穿越年代"], ["40", "现代言情"], ["41", "闪婚离婚"], ["42", "女恋总裁"]] }
];
const TVFANS_GENRES = ["剧情", "喜剧", "爱情", "动作", "惊悚", "恐怖", "犯罪", "悬疑", "冒险", "奇幻", "纪录片", "科幻", "传记", "历史", "家庭", "同性", "战争", "古装", "动画", "武侠", "音乐", "运动", "短片", "儿童"];
const TVFANS_AREAS = ["大陆", "中国大陆", "香港", "台湾", "日本", "韩国", "美国", "英国", "法国", "德国", "泰国", "其它"];
const TVFANS_SORTS = [["time", "最近更新"], ["time_add", "最新上架"], ["hits", "最多播放"], ["hits_week", "本周热门"], ["score", "最高评分"]];
let tvfansState = null;

WeBox.define({
  api: "1.2", id: "dev.webox.native.tvfans", name: "Destiny TV", version: "1.0.0",
  allowHttp: false, icon: TVFANS_SITE + "/favicon.svg", requires: ["html", "crypto"],
  cache: { list: 120, detail: 60, filters: 3600 },
  settings: { fields: [
    { key: "site", label: "网站地址", type: "url", default: TVFANS_SITE + "/", required: true, help: "网站的 HTTPS 根地址，通常无需修改。" },
    { key: "timeout", label: "请求超时（秒）", type: "number", default: 18, min: 5, max: 30, step: 1 }
  ] },
  async filters(ctx, req) { return tvfansFilters(); },
  async list(ctx, req) { return tvfansList(ctx, req); },
  async search(ctx, req) { return tvfansSearch(ctx, req); },
  async detail(ctx, req) { return tvfansDetail(ctx, req); },
  async play(ctx, req) { return tvfansPlay(ctx, req); }
});

function tvfansFilters() {
  const browse = ["all"].concat(TVFANS_TYPES.map(t => t.id));
  const result = [{ key: "category", label: "栏目", type: "select", default: "featured", options: [
    { label: "精选推荐", value: "featured" }, { label: "正在热播", value: "hot" }, { label: "最近更新", value: "latest" },
    ...TVFANS_TYPES.map(t => ({ label: t.name, value: t.id })), { label: "全部影视", value: "all", home: false }
  ] }];
  for (const t of TVFANS_TYPES) result.push({
    key: "type" + t.id, label: t.name + "分类", type: "select", default: "",
    options: [{ label: "全部", value: "" }].concat(t.children.map(x => ({ label: x[1], value: x[0] }))),
    showWhen: { key: "category", equals: t.id }
  });
  const year = new Date().getFullYear();
  for (const [key, label, values] of [
    ["genre", "类型", TVFANS_GENRES], ["year", "年份", Array.from({ length: 10 }, (_, i) => String(year - i))], ["area", "地区", TVFANS_AREAS]
  ]) result.push({ key, label, type: "select", default: "", options: [{ label: "全部", value: "" }].concat(values.map(v => ({ label: v, value: v }))), showWhen: { key: "category", oneOf: browse } });
  result.push({ key: "sort", label: "排序", type: "select", default: "time", options: TVFANS_SORTS.map(x => ({ label: x[1], value: x[0] })), showWhen: { key: "category", oneOf: browse } });
  // 搜索接口不支持这些目录筛选，不声明 searchable，避免伪装成站内筛选搜索。
  return result;
}

function tvfansSession(ctx) {
  const configured = String(ctx.settings.site || TVFANS_SITE).trim();
  if (!/^https:\/\/[^/?#@\s]+\/?$/i.test(configured) || /[\\\x00-\x20]/.test(configured)) ctx.fail("CONFIG_REQUIRED", "请填写 HTTPS 网站根地址", { fields: ["site"] });
  let site;
  try { site = ctx.url.origin(configured); } catch (e) { ctx.fail("CONFIG_REQUIRED", "网站地址无效", { fields: ["site"] }); }
  const timeout = ctx.settings.timeout == null ? 18 : ctx.settings.timeout;
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 30) ctx.fail("CONFIG_REQUIRED", "请求超时应为 5–30 秒", { fields: ["timeout"] });
  const key = JSON.stringify([site, timeout]);
  if (!tvfansState || tvfansState.key !== key || tvfansState.generation !== ctx.cache.generation) {
    tvfansState = { key, site, timeout, generation: ctx.cache.generation, home: null, publicKey: null, refreshBatch: null };
  }
  return tvfansState;
}

function tvfansHeader(headers, name) {
  const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key]) : "";
}

async function tvfansGet(ctx, path, query) {
  ctx.signal.throwIfAborted();
  const state = tvfansSession(ctx);
  const response = await ctx.http.get(ctx.url.resolve(path, state.site + "/"), {
    query: query || {}, responseType: "text", timeoutMs: state.timeout * 1000,
    headers: { "User-Agent": TVFANS_UA, Referer: state.site + "/", Accept: "text/html,application/json;q=0.9,*/*;q=0.8" }
  });
  ctx.signal.throwIfAborted();
  if (ctx.url.origin(response.url) !== state.site) ctx.fail("INVALID_RESPONSE", "网站跳转到其他域名，请检查网站地址");
  const text = typeof response.data === "string" ? response.data : "";
  if (response.status === 429) {
    const value = tvfansHeader(response.headers, "Retry-After"), n = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
    ctx.fail("RATE_LIMITED", "网站请求过于频繁，请稍后重试", Number.isFinite(n) && n > 0 ? { retryAfterSeconds: Math.min(3600, n) } : {});
  }
  if (response.status === 401 || response.status === 403 || /<title>\s*(?:Just a moment|Attention Required|人机验证|安全验证)/i.test(text) || /\b_cf_chl_opt\b/.test(text)) ctx.fail("AUTH_REQUIRED", "网站要求登录或访问验证，当前会话无法访问");
  if (response.status === 404) ctx.fail("NOT_FOUND", "内容或网站接口不存在");
  if (response.status < 200 || response.status >= 300) ctx.fail("NETWORK", "网站请求失败，请稍后重试");
  if (!text) ctx.fail("INVALID_RESPONSE", "网站返回了空响应");
  return { text, headers: response.headers, url: response.url };
}

function tvfansJson(ctx, text) {
  try { return JSON.parse(text); } catch (e) { ctx.fail("INVALID_RESPONSE", "网站返回的数据格式无效"); }
}

// React Router SSR 的 enqueue 参数是 JSON 字符串。读取文字并解引用，绝不 eval。
function tvfansPageData(ctx, html) {
  const marker = "streamController.enqueue(", chunks = [];
  let position = 0;
  while ((position = html.indexOf(marker, position)) >= 0) {
    ctx.signal.throwIfAborted();
    let start = position + marker.length;
    while (/\s/.test(html.charAt(start)) && start < html.length) start++;
    if (html.charAt(start) !== '"') ctx.fail("INVALID_RESPONSE", "网页数据不是可读取的 JSON 字符串");
    let end = start + 1;
    for (; end < html.length; end++) {
      if (html.charAt(end) === "\\") end++;
      else if (html.charAt(end) === '"') break;
    }
    if (end >= html.length) ctx.fail("INVALID_RESPONSE", "网页数据不完整");
    const chunk = tvfansJson(ctx, html.slice(start, end + 1));
    if (typeof chunk !== "string") ctx.fail("INVALID_RESPONSE", "网页数据块无效");
    chunks.push(chunk); position = end + 1;
  }
  if (!chunks.length) ctx.fail("INVALID_RESPONSE", "未找到影片数据，网站结构可能已变化");
  const initial = chunks.join("").split("\n")[0];
  const table = tvfansJson(ctx, initial);
  if (!Array.isArray(table) || !table.length || table.length > 100000) ctx.fail("INVALID_RESPONSE", "网页数据表无效");
  const cache = new Map(), active = new Set();
  let visited = 0;
  function read(index, depth) {
    if (++visited % 128 === 0) ctx.signal.throwIfAborted();
    if (!Number.isInteger(index) || depth > 100) ctx.fail("INVALID_RESPONSE", "网页数据引用无效");
    if (index === -5 || index === -1) return null;
    if (index < 0 || index >= table.length || active.has(index)) ctx.fail("INVALID_RESPONSE", "网页数据引用越界或循环");
    if (cache.has(index)) return cache.get(index);
    const value = table[index];
    if (value === null || typeof value !== "object") {
      if (typeof value === "number" && !Number.isFinite(value)) ctx.fail("INVALID_RESPONSE", "网页数据包含无效数值");
      return value;
    }
    if (Array.isArray(value) && typeof value[0] === "string") {
      if (value[0] === "D") {
        const date = new Date(value[1]);
        if (!Number.isFinite(date.getTime())) ctx.fail("INVALID_RESPONSE", "网页日期格式无效");
        return date.toISOString();
      }
      ctx.fail("INVALID_RESPONSE", "网页使用了尚未支持的数据编码");
    }
    active.add(index);
    const result = Array.isArray(value) ? [] : Object.create(null);
    if (Array.isArray(value)) for (const reference of value) result.push(read(reference, depth + 1));
    else for (const key of Object.keys(value)) {
      if (!/^_\d+$/.test(key)) ctx.fail("INVALID_RESPONSE", "网页对象引用无效");
      const name = read(Number(key.slice(1)), depth + 1);
      if (typeof name !== "string" || ["__proto__", "constructor", "prototype"].includes(name)) ctx.fail("INVALID_RESPONSE", "网页对象字段无效");
      result[name] = read(value[key], depth + 1);
    }
    active.delete(index); cache.set(index, result); return result;
  }
  const data = read(0, 0);
  if (!data || !data.loaderData || data.errors) ctx.fail("INVALID_RESPONSE", "网站页面加载失败");
  return data.loaderData;
}

async function tvfansRoute(ctx, path, query, route) {
  const response = await tvfansGet(ctx, path, query);
  const loaders = tvfansPageData(ctx, response.text);
  const value = loaders[route];
  if (!value || typeof value !== "object") ctx.fail("INVALID_RESPONSE", "影片页面数据缺失");
  return value;
}

function tvfansFresh(ctx, entry, seconds) {
  return !!entry && ctx.cache.seconds(seconds) > 0 && Date.now() - entry.savedAt < ctx.cache.seconds(seconds) * 1000;
}

async function tvfansHome(ctx, req, category) {
  const state = tvfansSession(ctx);
  let force = !!req.refresh;
  if (force && req.surface === "home") {
    // 同一批首页栏目刷新共享新主页；再次出现相同栏目，视为新一轮刷新。
    const batch = state.refreshBatch;
    if (batch && Date.now() - batch.startedAt < 10000 && !batch.seen.has(category) && state.home) force = false;
    else state.refreshBatch = { startedAt: Date.now(), seen: new Set() };
    state.refreshBatch.seen.add(category);
  } else state.refreshBatch = null;
  if (!force && tvfansFresh(ctx, state.home, 120)) return state.home.value;
  state.home = null;
  const value = await tvfansRoute(ctx, "/", {}, "routes/home");
  if (!value.home || !Array.isArray(value.home.sections)) ctx.fail("INVALID_RESPONSE", "网站首页栏目数据无效");
  ctx.signal.throwIfAborted();
  if (state === tvfansSession(ctx) && ctx.cache.seconds(120) > 0) state.home = { value: value.home, savedAt: Date.now() };
  return value.home;
}

function tvfansId(ctx, value) {
  const id = String(value == null ? "" : value);
  if (!/^[1-9]\d{0,14}$/.test(id) || !Number.isSafeInteger(Number(id))) ctx.fail("NOT_FOUND", "影片或选集标识无效");
  return id;
}

function tvfansKind(vod, groups) {
  const main = String(vod.typeId1 || vod.typeId || "");
  const multi = groups ? groups.some(g => g.episodes.length > 1) : Number(vod.total) > 1 || Number(vod.serial) > 1;
  if (["6", "11", "15", "34"].includes(main)) return "series";
  if (main === "1") return multi ? (String(vod.typeId) === "32" ? "series" : "unknown") : "movie";
  return "unknown";
}

function tvfansUrl(ctx, value, base) {
  if (typeof value !== "string" || !value || value.length > 8192 || /[\\\x00-\x20]/.test(value)) return "";
  let resolved;
  try { resolved = ctx.url.resolve(value, base); } catch (e) { return ""; }
  return /^https:\/\/[^/?#@\s]+(?:[/?#]|$)/i.test(resolved) ? resolved : "";
}

function tvfansCard(ctx, vod) {
  if (!vod || typeof vod !== "object" || typeof vod.name !== "string" || !vod.name.trim()) ctx.fail("INVALID_RESPONSE", "影片缺少真实名称");
  const card = { id: tvfansId(ctx, vod.id), title: vod.name.trim().slice(0, 240), kind: tvfansKind(vod) };
  const poster = tvfansUrl(ctx, vod.pic || vod.picThumb, tvfansSession(ctx).site + "/");
  if (poster) card.poster = poster;
  const subtitle = [vod.remarks, vod.year, vod.area].filter(v => typeof v === "string" && v.trim()).join(" · ").slice(0, 1024);
  if (subtitle) card.subtitle = subtitle;
  const score = Number(vod.score);
  if (Number.isFinite(score) && score > 0 && score <= 10) card.rating = { value: score, scale: 10, label: "评分" };
  return card;
}

function tvfansCards(ctx, rows) {
  if (!Array.isArray(rows) || rows.length > 1000) ctx.fail("INVALID_RESPONSE", "影片列表格式无效");
  const seen = new Set(), items = [];
  for (const row of rows) {
    ctx.signal.throwIfAborted();
    const card = tvfansCard(ctx, row);
    if (!seen.has(card.id)) { seen.add(card.id); items.push(card); }
  }
  return items;
}

function tvfansScope(ctx, values) { return JSON.stringify([tvfansSession(ctx).site].concat(values)); }
function tvfansCursor(ctx, cursor, scope) {
  if (cursor == null) return 1;
  if (typeof cursor !== "string" || cursor.length > 2048) ctx.fail("INVALID_RESPONSE", "分页游标无效，请刷新");
  const value = tvfansJson(ctx, cursor);
  if (!value || Object.keys(value).sort().join(",") !== "page,scope,v" || value.v !== 1 || value.scope !== scope || !Number.isInteger(value.page) || value.page < 2 || value.page > 100000) ctx.fail("INVALID_RESPONSE", "分页条件已变化，请刷新");
  return value.page;
}
function tvfansNext(scope, page, pages) { return page < pages ? JSON.stringify({ v: 1, scope, page: page + 1 }) : null; }

async function tvfansList(ctx, req) {
  const filters = req.filters || {}, category = filters.category || "featured";
  const type = TVFANS_TYPES.find(t => t.id === category);
  if (!["featured", "hot", "latest", "all"].includes(category) && !type) ctx.fail("INVALID_RESPONSE", "栏目不存在，请刷新筛选");
  if (req.surface === "home" || ["featured", "hot", "latest"].includes(category)) {
    if (category === "all") ctx.fail("UNSUPPORTED", "全部影视仅在打开目录后加载");
    if (req.cursor != null) ctx.fail("INVALID_RESPONSE", "首页栏目没有下一页，请打开分类目录");
    const home = await tvfansHome(ctx, req, category);
    const rows = category === "featured" ? home.banner : category === "hot" ? home.hot : category === "latest" ? home.latest : home.sections.find(s => String(s.type && s.type.id) === category)?.list;
    return { items: tvfansCards(ctx, rows), nextCursor: null };
  }
  const child = type ? filters["type" + category] || "" : "";
  if (child && !type.children.some(x => x[0] === child)) ctx.fail("INVALID_RESPONSE", "子分类无效");
  const query = { by: filters.sort || "time" };
  if (!TVFANS_SORTS.some(x => x[0] === query.by)) ctx.fail("INVALID_RESPONSE", "排序条件无效");
  for (const [key, parameter] of [["genre", "class"], ["year", "year"], ["area", "area"]]) {
    const value = filters[key] || "";
    if (typeof value !== "string" || value.length > 100 || /[\x00-\x1f]/.test(value)) ctx.fail("INVALID_RESPONSE", "筛选条件无效");
    if (value) query[parameter] = value;
  }
  const scope = tvfansScope(ctx, ["list", "browse", category, child, query]);
  const page = tvfansCursor(ctx, req.cursor, scope); query.page = String(page);
  const route = await tvfansRoute(ctx, category === "all" ? "/vod/type" : "/vod/type/" + (child || category), query, "routes/vod-type");
  const list = route.list;
  if (!list || list.page !== page || !Number.isInteger(list.pageCount) || list.pageCount < 0 || list.pageCount > 100000 || !Number.isInteger(list.pageSize) || list.pageSize < 1 || list.pageSize > 1000) ctx.fail("INVALID_RESPONSE", "网站分页数据无效");
  return { items: tvfansCards(ctx, list.list), nextCursor: tvfansNext(scope, page, list.pageCount) };
}

async function tvfansSearch(ctx, req) {
  const query = String(req.query || "").trim();
  if (!query) return { items: [], nextCursor: null };
  if (query.length > 200) ctx.fail("INVALID_RESPONSE", "搜索词过长");
  const scope = tvfansScope(ctx, ["search", query]), page = tvfansCursor(ctx, req.cursor, scope);
  const route = await tvfansRoute(ctx, "/search", { wd: query, mid: "1", page: String(page) }, "search");
  const result = route.result, vod = result && result.vod;
  if (!result || result.wd !== query || result.page !== page || !Number.isInteger(result.pageSize) || result.pageSize < 1 || result.pageSize > 1000 || !vod || !Number.isInteger(vod.total) || vod.total < 0 || vod.total > 10000000) ctx.fail("INVALID_RESPONSE", "搜索结果或分页数据无效");
  return { items: tvfansCards(ctx, vod.list), nextCursor: tvfansNext(scope, page, Math.ceil(vod.total / result.pageSize)) };
}

function tvfansGroups(ctx, rows) {
  if (!Array.isArray(rows)) ctx.fail("INVALID_RESPONSE", "选集数据缺失");
  const ids = new Set();
  return rows.map(row => {
    if (!row || typeof row.from !== "string" || !row.from.trim() || row.from.length > 120 || !Array.isArray(row.episodes)) ctx.fail("INVALID_RESPONSE", "播放线路数据无效");
    const id = row.from;
    if (ids.has(id)) ctx.fail("INVALID_RESPONSE", "播放线路身份重复");
    ids.add(id); tvfansId(ctx, row.sid);
    const seen = new Set();
    return { id, name: String(row.player && row.player.name || row.from).slice(0, 240), episodes: row.episodes.map(episode => {
      ctx.signal.throwIfAborted();
      const eid = tvfansId(ctx, episode.nid);
      if (seen.has(eid) || typeof episode.name !== "string" || !episode.name.trim()) ctx.fail("INVALID_RESPONSE", "选集名称或身份无效");
      seen.add(eid); return { id: eid, name: episode.name.trim().slice(0, 240) };
    }) };
  });
}

async function tvfansDetail(ctx, req) {
  const id = tvfansId(ctx, req.id);
  const route = await tvfansRoute(ctx, "/vod/detail/" + id, {}, "routes/vod-detail");
  const vod = route.vod;
  if (!vod || tvfansId(ctx, vod.id) !== id) ctx.fail("NOT_FOUND", "网站返回了其他影片，请刷新");
  if (route.access && route.access.canView === false) ctx.fail("AUTH_REQUIRED", "当前内容不可访问或需要登录");
  const groups = tvfansGroups(ctx, vod.playList);
  const detail = { id: req.id, kind: tvfansKind(vod, groups), groups };
  if (typeof vod.name === "string" && vod.name.trim()) detail.title = vod.name.trim().slice(0, 240);
  const poster = tvfansUrl(ctx, vod.pic || vod.picThumb, tvfansSession(ctx).site + "/");
  if (poster) detail.poster = poster;
  const text = typeof vod.content === "string" ? vod.content : typeof vod.blurb === "string" ? vod.blurb : "";
  if (text) { const $ = ctx.html.load(text); $("script,style").remove(); detail.summary = $.root().text().replace(/\s+/g, " ").trim().slice(0, 65536); }
  return detail;
}

function tvfansBytes(text) {
  if (typeof text !== "string" || !text || text.length > 6 * 1024 * 1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) throw Error("Invalid Base64");
  const raw = atob(text), result = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
  return result;
}
function tvfansHex(bytes) { let text = ""; for (const byte of bytes) text += byte.toString(16).padStart(2, "0"); return text; }

function tvfansRsaPublic(pem) {
  if (typeof pem !== "string" || pem.length > 8192 || !/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----\s*$/.test(pem)) throw Error("Invalid public key");
  const bytes = tvfansBytes(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""));
  function tlv(position, limit, tag) {
    if (position + 2 > limit || bytes[position++] !== tag) throw Error("Invalid DER tag");
    let size = bytes[position++];
    if (size & 128) {
      const count = size & 127;
      if (!count || count > 4 || position + count > limit) throw Error("Invalid DER length");
      size = 0; for (let i = 0; i < count; i++) size = size * 256 + bytes[position++];
    }
    if (position + size > limit) throw Error("Truncated DER");
    return { start: position, end: position + size };
  }
  const outer = tlv(0, bytes.length, 48);
  if (outer.end !== bytes.length) throw Error("Invalid SPKI");
  const algorithm = tlv(outer.start, outer.end, 48);
  if (tvfansHex(bytes.subarray(algorithm.start, algorithm.end)) !== "06092a864886f70d0101010500") throw Error("Not an RSA public key");
  const bit = tlv(algorithm.end, outer.end, 3);
  if (bit.end !== outer.end || bytes[bit.start] !== 0) throw Error("Invalid SPKI bits");
  const sequence = tlv(bit.start + 1, bit.end, 48), modulus = tlv(sequence.start, sequence.end, 2), exponent = tlv(modulus.end, sequence.end, 2);
  if (sequence.end !== bit.end || exponent.end !== sequence.end || modulus.start === modulus.end || exponent.start === exponent.end) throw Error("Invalid RSA integers");
  if (bytes[modulus.start] & 128 || bytes[exponent.start] & 128) throw Error("Negative RSA integer");
  const n = BigInt("0x" + tvfansHex(bytes.subarray(modulus.start, modulus.end))), e = BigInt("0x" + tvfansHex(bytes.subarray(exponent.start, exponent.end)));
  const length = Math.ceil(n.toString(16).length / 2);
  if (length < 128 || length > 512 || e < 3n || e > 4294967295n || !(e & 1n)) throw Error("Unsupported RSA size");
  return { n, e, length };
}

// 网站 V1 响应使用 RSA 公钥还原 PKCS#1 块；不是 ctx.crypto.rsaDecrypt 的私钥接口。
function tvfansUnwrap(ctx, encoded, key) {
  const bytes = tvfansBytes(encoded);
  if (bytes.length !== key.length) throw Error("Invalid RSA block size");
  let base = BigInt("0x" + tvfansHex(bytes)), exponent = key.e, result = 1n;
  if (base >= key.n) throw Error("RSA block out of range");
  while (exponent > 0n) {
    ctx.signal.throwIfAborted();
    if (exponent & 1n) result = result * base % key.n;
    base = base * base % key.n; exponent >>= 1n;
  }
  const hex = result.toString(16).padStart(key.length * 2, "0"), block = new Uint8Array(key.length);
  for (let i = 0; i < block.length; i++) block[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (block[0] !== 0 || ![1, 2].includes(block[1])) throw Error("Invalid RSA padding");
  let end = 2;
  for (; end < block.length && block[end] !== 0; end++) if (block[1] === 1 && block[end] !== 255) throw Error("Invalid RSA padding bytes");
  if (end < 10 || block.length - end - 1 !== 32) throw Error("Invalid AES key size");
  return tvfansHex(block.subarray(end + 1));
}

async function tvfansPublicKey(ctx, force) {
  const state = tvfansSession(ctx);
  if (!force && tvfansFresh(ctx, state.publicKey, 3600)) return { value: state.publicKey.value, pem: state.publicKey.pem, cached: true };
  state.publicKey = null;
  const response = await tvfansGet(ctx, "/api/crypto/public-key"), data = tvfansJson(ctx, response.text);
  let value;
  try { value = tvfansRsaPublic(data && data.publicKey); } catch (e) { ctx.fail("INVALID_RESPONSE", "网站公开公钥格式无效"); }
  ctx.signal.throwIfAborted();
  if (state === tvfansSession(ctx) && ctx.cache.seconds(3600) > 0) state.publicKey = { value, pem: data.publicKey, savedAt: Date.now() };
  return { value, pem: data.publicKey, cached: false };
}

function tvfansDecrypt(ctx, envelope, key) {
  const iv = tvfansBytes(envelope.iv), tag = tvfansBytes(envelope.t), cipher = tvfansBytes(envelope.d);
  if (iv.length !== 12 || tag.length !== 16 || cipher.length > 4 * 1024 * 1024) throw Error("Invalid AES-GCM envelope");
  const hexKey = tvfansUnwrap(ctx, envelope.k, key);
  const plain = ctx.crypto.aesDecrypt(tvfansHex(cipher) + tvfansHex(tag), hexKey, tvfansHex(iv), {
    mode: "GCM", padding: "NoPadding", keyEncoding: "hex", ivEncoding: "hex", inputEncoding: "hex", outputEncoding: "utf8"
  });
  return JSON.parse(plain);
}

async function tvfansPlaybackData(ctx, id, refresh) {
  const response = await tvfansGet(ctx, "/api/vod/" + id + "/play"), data = tvfansJson(ctx, response.text);
  const version = tvfansHeader(response.headers, "X-Enc-V");
  if (version === "2" || data && data.v === 2) ctx.fail("UNSUPPORTED", "网站改用了 V2 加密，请更新此内容源");
  if (data && Array.isArray(data.playList) && tvfansHeader(response.headers, "X-Enc") !== "1") return data;
  if (!data || typeof data.k !== "string" || typeof data.iv !== "string" || typeof data.d !== "string" || typeof data.t !== "string") ctx.fail("INVALID_RESPONSE", "播放接口数据格式无效");
  let key = await tvfansPublicKey(ctx, refresh);
  try { return tvfansDecrypt(ctx, data, key.value); } catch (e) {
    ctx.signal.throwIfAborted();
    // 公钥轮换时只有限刷新一次，不重复抓取选集或轮换域名。
    if (key.cached) {
      const fresh = await tvfansPublicKey(ctx, true);
      if (fresh.pem !== key.pem) try { return tvfansDecrypt(ctx, data, fresh.value); } catch (retry) { ctx.signal.throwIfAborted(); }
    }
    ctx.fail("INVALID_RESPONSE", "播放数据解密失败，网站协议可能已变化");
  }
}

async function tvfansPlay(ctx, req) {
  const id = tvfansId(ctx, req.contentId), episodeId = tvfansId(ctx, req.episodeId);
  if (typeof req.groupId !== "string" || !req.groupId || req.groupId.length > 120) ctx.fail("NOT_FOUND", "播放线路标识无效");
  if (req.purpose === "download") ctx.fail("UNSUPPORTED", "此源暂不提供下载，请使用在线播放");
  const data = await tvfansPlaybackData(ctx, id, !!req.refresh);
  if (!data || !data.vod || tvfansId(ctx, data.vod.id) !== id) ctx.fail("NOT_FOUND", "播放数据与影片不匹配，请重新打开详情");
  if (!data.access || typeof data.access.canPlay !== "boolean") ctx.fail("INVALID_RESPONSE", "播放权限信息缺失");
  if (!data.access.canPlay || data.access.previewOnly === true) ctx.fail("AUTH_REQUIRED", "当前内容需要登录、解锁或仅支持网页试看");
  if (data.jumpurl) ctx.fail("UNSUPPORTED", "此内容要求转到其他网站播放");
  tvfansGroups(ctx, data.playList);
  const group = data.playList.find(g => g.from === req.groupId);
  const episode = group && group.episodes.find(e => String(e.nid) === episodeId);
  if (!group || !episode) ctx.fail("NOT_FOUND", "线路或选集已变化，请重新打开详情");
  if (group.player && group.player.parse) ctx.fail("UNSUPPORTED", "此线路需要尚未支持的网页解析器");
  const state = tvfansSession(ctx), url = tvfansUrl(ctx, episode.url, state.site + "/");
  if (!url) ctx.fail("INVALID_RESPONSE", "选集播放地址无效");
  const path = url.split(/[?#]/)[0].toLowerCase();
  let mime;
  if (path.endsWith(".m3u8")) mime = "application/vnd.apple.mpegurl";
  else if (path.endsWith(".mp4") || path.endsWith(".m4v")) mime = "video/mp4";
  else if (path.endsWith(".mpd")) mime = "application/dash+xml";
  else if (path.endsWith(".webm")) mime = "video/webm";
  else if (group.player && group.player.type === "hls" && !/\.(?:html?|php|aspx?)$/.test(path)) mime = "application/vnd.apple.mpegurl";
  else ctx.fail("UNSUPPORTED", "此线路不是已支持的直接媒体地址");
  ctx.signal.throwIfAborted();
  return { sources: [{ id: "line:" + req.groupId, name: String(group.player && group.player.name || group.from).slice(0, 240), url, mime, downloadable: false,
    headers: { "User-Agent": TVFANS_UA, Referer: state.site + "/vod/play/" + id + "/" + group.sid + "/" + episodeId, Origin: state.site }
  }] };
}
