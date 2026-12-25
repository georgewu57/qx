// MemoJav — WeBox 1.1
// 站点: https://memojav.org/
// 实测依据 (2026-11-17, 首页/列表/详情/embed 播放器均已实测):
// - 卡片: #relative-video a.video-item, img.video-poster, .video-metadata, .video-title
// - 分页: <基地址>/page-<N>, 相对 href "page-<N>"; /video/ 共 2145 页, /best/ 22 页, 每页 10 张; 首页无分页
// - 详情: h1#title, meta og:image, p#title-description, .details-block, iframe src=/embed/<编号>
// - 搜索: 本站无站内搜索, 搜索框走 Google site:memojav.org; 本脚本 search 仅支持按番号精确查找
//
// 播放 (2026-11-17 真实浏览器 Network 实测):
// - /embed/<编号> 是 JW Player + MSE, video.src 是 blob:, 正片走 HLS, 地址不在页面 HTML 里
// - 播放器实际请求: GET /hls/get_video_info.php?id=<编号>&sig=<10位>&sts=<数字>
//   → 响应体前缀 "for (;;);" 后跟 JSON: {type:"hls", url:"<encodeURIComponent 过的 m3u8>", success:true}
//   其它 type: "mp4" / "encoding"(转码中) / "deleted"(已下架); success:false 时带 reason
// - 签名算法明文写在 /static/main.js 的 video_sig(): sig = btoa(毫秒时间戳) 取倒数第 12 位起 10 位,
//   sts = 1 + Σ sig[i].charCodeAt(0) * i * 1743 (i 从 0 起)
// - m3u8 是 VOD + fMP4(#EXT-X-MAP: init.mp4 + masterN.m4s), 直连不需要 Referer/Cookie
//   ffprobe 实测 PRED-907 时长 7242.43 秒 = 整片 2:00:42, 与播放器一致
// - 只提供正片: 拿不到就如实报错, 不拿别的片源顶上
const DEFAULT_SITE = "https://memojav.org";
// 宿主 api 1.2 才会传 surface('home'|'browse') 和 limit, 用它们代替写死条数.
// 首页不复用: 站上给 27 张卡片, 一屏看得见 3-9 个, 给 15 条够滑两屏还有余量.
const HOME_LIMIT = 15;
// 浏览页每页 10 张是站上限, 宿主 limit 只是上限提示, 不主动截断浏览页
const BROWSE_LIMIT = 30;
// 标题压到 60: 站上 alt 平均 200+ 字符的英文长句, 每行都要重新排版
const LIST_TITLE_MAX = 60;
// 列表封面宽度要按「物理像素」算: 卡片是一行两列, 手机 CSS 宽约 180px, 3x DPR = 540 物理像素.
// 之前给 330 是照抄 missav 的 cover-t.jpg, 但那只是它的占位尺寸, 在 3x 屏上等于放大 1.6 倍 -> 糊.
// 取 pl.jpg(800x538 原图) 缩到 540 + q=82, 实测单张 ~47KB webp, 带 2 年缓存; ps.jpg(147x200) 绝不能再放大用.
// 竖版裁切后卡片高度 = 宽 * 538/400 = 1.345 倍. 3 列布局屏宽 360dp*3x ≈ 每卡 360px
const POSTER_WIDTHS = { hd: 360, sd: 300, fast: 240 };
const LIST_POSTER_W = 360;
const POSTER_QUALITY = 82;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

WeBox.define({
  api: "1.2",
  id: "org.memojav.webox",
  name: "MemoJav",
  version: "1.8.1",
  requires: ["html"],
  cache: { list: 180, detail: 60, filters: 3600 },
  settings: {
    fields: [
      { key: "site", label: "站点地址", type: "url", default: DEFAULT_SITE },
      { key: "timeout", label: "请求超时秒数", type: "number", default: 15, min: 5, max: 30, step: 1 },
      // DMM 的 pics.dmm.co.jp 不带 Cache-Control/ETag, WebView 每帧重新下载原始图, 滑动必卡;
      // i0.wp.com(Photon) 会把图缩到指定宽度并带 2 年缓存, 实测同图 200px 版 13KB + max-age=63115200
      { key: "posterProxy", label: "封面加载方式", type: "select", default: "wp",
        options: [
          { label: "加速代理（推荐，带长缓存）", value: "wp" },
          { label: "直连 DMM 原图", value: "direct" }
        ] },
      // 卡片一行两列, 手机 CSS 宽约 180px; 3x 屏物理像素 = 540. 540 档最清晰, 330 档省 45% 流量
      // DMM 横版海报左半是剧照拼贴、右半才是竖版封面; 卡片是竖版框, 裁右半才不会主体偏一边
      // 标题/简介语言: 站点原文是英文; 可选去 JavBus 取日文原版, 或翻成中文
      // 默认英文 = 不加任何额外请求, 最快
      { key: "titleLang", label: "标题与简介语言", type: "select", default: "en",
        options: [
          { label: "英文原文（默认，最快）", value: "en" },
          { label: "日文原版（JavBus）", value: "jp" },
          { label: "中文翻译", value: "zh" }
        ] },
      { key: "posterLayout", label: "封面构图", type: "select", default: "portrait",
        options: [
          { label: "竖版（裁右半，推荐）", value: "portrait" },
          { label: "完整横版", value: "full" }
        ] },
      { key: "posterQuality", label: "封面清晰度", type: "select", default: "hd",
        options: [
          { label: "高清 540px（推荐，3x 屏不糊）", value: "hd" },
          { label: "标准 400px（省流量）", value: "sd" },
          { label: "极速 300px（老机器）", value: "fast" }
        ] }
    ]
  },

  async filters(ctx) {
    const options = [
      // home:true 告诉宿主这个选项就是首页(surface=home), api 1.2 起支持
      { label: "首页热门", value: "/", home: true },
      { label: "最新视频", value: "/video/" },
      { label: "最佳视频", value: "/best/" }
    ];
    // 分类从 /categories 现抓, 失败也不让 filters 整个挂掉, 只保留上面三项.
    // 站上有 256 个分类, 全塞进下拉 = 259 个选项 / 14.6KB, 宿主渲染这个下拉本身就掉帧.
    // 只留前 40 个(站点按热度排), 够用且轻.
    const MAX_CATEGORIES = 40;
    let added = 0;
    try {
      const $ = ctx.html.load(await fetchHtml(ctx, "/categories"));
      const seen = new Set(options.map(o => o.value));
      $('a[href^="/categories/"]').each((_, el) => {
        const href = String($(el).attr("href") || "");
        const label = clean($(el).text(), 80);
        if (added >= MAX_CATEGORIES) return false;
        if (!/^\/categories\/[A-Za-z0-9\-_()]+$/.test(href) || !label || seen.has(href)) return;
        seen.add(href);
        options.push({ label, value: href });
        added++;
      });
    } catch (e) {
      ctx.signal.throwIfAborted();
      if (e && e.code === "CANCELLED") throw e;
    }
    return [{ key: "route", label: "栏目", type: "select", default: "/", options }];
  },

  async list(ctx, req) {
    const page = parsePage(ctx, req.cursor);
    const route = String((req.filters && req.filters.route) || "/");
    if (!/^\/$|^\/video\/$|^\/best\/$|^\/categories\/[A-Za-z0-9\-_()]+$/.test(route))
      ctx.fail("INVALID_RESPONSE", "栏目无效，请重新读取分类");
    if (route === "/" && page > 1) return { items: [], nextCursor: null };
    const path = page === 1 ? route : route + "page-" + page;
    const html = await fetchHtml(ctx, path);
    const $ = ctx.html.load(html);
    let items = parseCards(ctx, $, html);
    if (!items.length) ctx.fail("INVALID_RESPONSE", "目录结构已变化，未找到影片卡片");
    // 首页不可分页, 站上给 27 张卡片; 一屏看得见 3-9 个, 剩下全是白渲染的文本排版.
    // api 1.2 起宿主会传 surface 和 limit, 按它给的上限收, 收不动就用 HOME_LIMIT 兜底.
    if (route === "/") {
      const cap = Math.min(clampLimit(req), HOME_LIMIT);
      items = items.slice(0, cap);
    }
    let nextCursor = null;
    if (route !== "/") {
      const next = "page-" + (page + 1);
      const hasNext = $('a[href="' + next + '"]').length > 0 ||
        $('a[href$="/' + next + '"]').length > 0;
      if (hasNext) nextCursor = String(page + 1);
    }
    // 标题语言: en 什么都不做(默认, 最快); jp 去 JavBus 取日文原版; zh 走翻译
    const lang = titleLang(ctx);
    if (lang !== "en" && items.length) {
      try {
        if (lang === "jp") {
          const jp = await javbusTitles(ctx, items.map(it => it.id));
          items.forEach(it => { if (jp[it.id]) it.title = clean(jp[it.id], LIST_TITLE_MAX); });
          // JavBus 挂了就退中文翻译, 不退英文 —— 用户选了 jp 就是想看非英文
          if (!Object.keys(jp).length) {
            const zh = await translateLines(ctx, items.map(it => it.title));
            items.forEach((it, i) => { if (zh[i]) it.title = clean(zh[i], LIST_TITLE_MAX); });
          }
        } else {
          const zh = await translateLines(ctx, items.map(it => it.title));
          items.forEach((it, i) => { if (zh[i]) it.title = clean(zh[i], LIST_TITLE_MAX); });
        }
      } catch (e) { ctx.signal.throwIfAborted(); }
    }
    return { items, nextCursor };
  },

  async search(ctx, req) {
    const query = String(req.query || "").trim().toUpperCase().replace(/\s+/g, "");
    if (!query) return { items: [], nextCursor: null };
    const page = parsePage(ctx, req.cursor);
    if (page > 1) return { items: [], nextCursor: null };
    // 本站无站内搜索接口, 只接受番号, 如 PRED-907 / SNOS-461
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(query) || query.length > 40)
      ctx.fail("UNSUPPORTED", "本站无站内搜索，仅支持按番号精确查找，例如 PRED-907");
    const html = await fetchHtml(ctx, "/video/" + query, true);
    if (!html) return { items: [], nextCursor: null };
    const $ = ctx.html.load(html);
    const detail = parseDetail(ctx, $, html, query);
    return { items: [{ id: query, title: detail.title || query, kind: "movie",
      ...(detail.poster ? { poster: detail.poster } : {}),
      ...(detail.subtitle ? { subtitle: detail.subtitle } : {}) }], nextCursor: null };
  },

  async detail(ctx, req) {
    const id = validateCode(ctx, req.id);
    const html = await fetchHtml(ctx, "/video/" + id);
    const $ = ctx.html.load(html);
    const detail = parseDetail(ctx, $, html, id);
    // 详情: jp 只换标题(JavBus 没简介), zh 标题+简介一起翻; 失败留英文
    const lang = titleLang(ctx);
    if (lang === "jp") {
      let got = false;
      try {
        const jp = await javbusTitles(ctx, [id]);
        if (jp[id]) { detail.title = jp[id]; got = true; }
      } catch (e) { ctx.signal.throwIfAborted(); }
      if (!got) {
        try {
          const zh = await translateLines(ctx, [detail.title]);
          if (zh[0]) detail.title = zh[0];
        } catch (e) { ctx.signal.throwIfAborted(); }
      }
    } else if (lang === "zh") {
      try {
        const src = [detail.title, detail.summary].filter(Boolean);
        if (src.length) {
          const zh = await translateLines(ctx, src);
          let k = 0;
          if (detail.title) detail.title = zh[k++] || detail.title;
          if (detail.summary) detail.summary = zh[k++] || detail.summary;
        }
      } catch (e) { ctx.signal.throwIfAborted(); }
    }
    return {
      id, kind: "movie",
      groups: [{ id: "main", name: "默认线路", episodes: [{ id, name: "正片" }] }],
      ...(detail.title ? { title: detail.title } : {}),
      ...(detail.poster ? { poster: detail.poster } : {}),
      ...(detail.summary ? { summary: detail.summary } : {})
    };
  },

  async play(ctx, req) {
    const id = validateCode(ctx, req.contentId);
    if (req.groupId !== "main") ctx.fail("NOT_FOUND", "选集已变化，请重新打开详情");
    if (String(req.episodeId || "") !== id) ctx.fail("NOT_FOUND", "选集已变化，请重新打开详情");
    const src = await resolveMainVideo(ctx, id);
    return { sources: [src] };
  }
});

// ---------- 正片: /hls/get_video_info.php + 前端签名 ----------
async function resolveMainVideo(ctx, id) {
  const base = baseSite(ctx);
  // 偶发边缘失败: 换新签名最多重试 3 次（签名里带毫秒时间戳, 必须每次重算）
  let lastFail = "取播放地址失败";
  for (let attempt = 0; attempt < 3; attempt++) {
    const api = base + "/hls/get_video_info.php?id=" + encodeURIComponent(id) + videoSig();
    let res = null;
    try {
      res = await ctx.http.get(api, {
        headers: { "User-Agent": UA, Accept: "*/*", Referer: base + "/" },
        responseType: "text", timeoutMs: timeoutMs(ctx)
      });
    } catch (e) {
      ctx.signal.throwIfAborted();
      lastFail = "取播放地址失败，请检查网络后重试";
      continue;
    }
    ctx.signal.throwIfAborted();
    if (res.status === 429) ctx.fail("RATE_LIMITED", "请求过于频繁，请稍后重试");
    if (res.status < 200 || res.status >= 300) { lastFail = "取播放地址失败（HTTP " + res.status + "）"; continue; }

    let text = String(res.data || "").trim();
    // 响应形如: for (;;);{"type":"hls",...}
    if (text.indexOf("for (;;);") === 0) text = text.slice(9);
    let info = null;
    try { info = JSON.parse(text); } catch (_) { info = null; }
    if (!info) { lastFail = "取播放地址失败：接口返回格式不认识"; continue; }

    if (!info.success) ctx.fail("NOT_FOUND", String(info.reason || "源站没有给出这段片源"));

    const type = String(info.type || "");
    if (type === "deleted") ctx.fail("NOT_FOUND", "源站已下架该片");
    if (type === "encoding") ctx.fail("NOT_FOUND", "源站仍在转码，稍后再试");
    if (type !== "hls" && type !== "mp4") ctx.fail("INVALID_RESPONSE", "未知片源类型：" + type);

    const raw = String(info.url || "").trim();
    let stream = raw;
    try { stream = decodeURIComponent(raw); } catch (_) { stream = raw; }
    if (!isMemoCdn(stream, id)) {
      // 不静默拒绝: 把实际拿到的地址报出来, 便于判断是站点换域名还是判断逻辑要改
      ctx.fail("INVALID_RESPONSE", "片源地址与预期不符：" + stream.slice(0, 120));
    }

    return {
      id: "main",
      name: type === "mp4" ? "正片（MP4）" : "正片（HLS）",
      url: stream,
      mime: type === "mp4" ? "video/mp4" : "application/vnd.apple.mpegurl",
      headers: { "User-Agent": UA, Referer: base + "/" },
      downloadable: true
    };
  }
  ctx.fail("NETWORK", lastFail);
}

// 只接受 https + *.memojav.* 域名 + /stream/<编号>/ 路径
// 注意: 这里不用 new URL() —— WeBox 沙箱不一定有 URL 全局对象, 抛异常会被误判成"域名不符"
function isMemoCdn(raw, id) {
  if (!raw || /[\r\n]/.test(raw)) return false;
  const s = String(raw).trim();
  const m = /^https:\/\/([A-Za-z0-9.-]+)\/(.+)$/i.exec(s);
  if (!m) return false;
  const host = m[1].toLowerCase();
  const path = m[2].toLowerCase();
  if (host.indexOf("memojav") < 0) return false;
  const code = String(id).toLowerCase();
  return path.indexOf("stream/" + code + "/") === 0;
}

// 对应站点 /static/main.js 的 video_sig(): btoa(毫秒时间戳) 取倒数第 12 位起 10 位
function videoSig() {
  const full = b64Encode(String(Date.now()));
  const start = Math.max(0, full.length - 12);
  const sig = full.substr(start, 10);
  let sts = 1;
  for (let i = 0; i < sig.length; i++) {
    sts += (sig.charCodeAt(i) * i * 1743);
  }
  return "&sig=" + encodeURIComponent(sig) + "&sts=" + sts;
}

const B64_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64Encode(input) {
  const bytes = [];
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i], b2 = bytes[i + 1], b3 = bytes[i + 2];
    out += B64_TABLE[b1 >> 2];
    out += B64_TABLE[((b1 & 3) << 4) | ((b2 || 0) >> 4)];
    out += (i + 1 < bytes.length) ? B64_TABLE[(((b2 || 0) & 15) << 2) | ((b3 || 0) >> 6)] : "=";
    out += (i + 2 < bytes.length) ? B64_TABLE[(b3 || 0) & 63] : "=";
  }
  return out;
}

// 封面地址: 默认走 i0.wp.com 缩图+长缓存; 站点图片本身没有缓存头, 直连会让列表反复重下
//
// 竖版裁切 (2026-11-17 实测确认):
// DMM 的 pl.jpg 是 800x538 横版, 由「左半=剧照拼贴 + 右半=竖版封面」拼成.
// ps.jpg(147x200) 就是右半的缩略图 —— 用 SSIM 比对, ps 对 pl 右半 0.972, 对左半 0.042.
// 所以竖版封面 = 裁 pl.jpg 的 x 400..800, y 0..538. Photon 的 crop=x,y,w,h 精确复现(SSIM 0.972).
// 卡片海报框是竖版, 给整张横版会被居中裁掉两侧、主体偏一边还糊; 直接裁右半铺满才对.
const CROP_PORTRAIT = "crop=400px,0,400px,538px&";

function posterUrl(ctx, raw, width) {
  if (!raw) return "";
  const mode = String((ctx.settings && ctx.settings.posterProxy) || "wp");
  if (mode !== "wp") return raw;
  const m = /^https?:\/\/([^\/]+)(\/.*)$/i.exec(raw);
  if (!m) return raw;
  const tier = String((ctx.settings && ctx.settings.posterQuality) || "hd");
  let w = width || LIST_POSTER_W;
  if (tier !== "hd" && w <= LIST_POSTER_W) w = POSTER_WIDTHS[tier] || w;
  const layout = String((ctx.settings && ctx.settings.posterLayout) || "portrait");
  const crop = layout === "portrait" ? CROP_PORTRAIT : "";
  return "https://i0.wp.com/" + m[1] + m[2] + "?" + crop + "w=" + w + "&quality=" + POSTER_QUALITY;
}

// DMM 海报: <编号>pl.jpg 是大图(实测 165KB), <编号>ps.jpg 是小图(14.5KB), pt.jpg 更小(6.5KB)
// 列表封面统一取大图 pl.jpg(800x538), 再由缓存代理缩到 LIST_POSTER_W
function fullOf(url) {
  return String(url || "").replace(/ps\.jpg(\?.*)?$/i, "pl.jpg");
}

// === 翻译 (2026-11-17 实测) ===
// Google clients5 端点免费匿名可用, 单次可带多条: q 里用 \n 合并, 返回也是 \n 分隔且行数对齐 (实测 15 条 1128 字符 0.53s).
// 注意: 不能用多个 q 参数(只认最后一个), 不能用 ||| 分隔(会被翻进正文), 只能用 \n.
// 失败一律回落英文原文, 绝不让翻译把列表拖挂.
const TRANSLATE_ENDPOINT = "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-CN";

function titleLang(ctx) {
  const v = String((ctx.settings && ctx.settings.titleLang) || "en");
  return v === "jp" || v === "zh" ? v : "en";
}

// JavBus 取日文原版标题 (2026-11-17 实测 10/10 命中).
// 必须带齐三个 cookie, 少一个就 302 到 /doc/driver-verify: existmag=mag; age=verified; dv=1
// 标题在 <h3>番号 日文标题 女优</h3>, 去掉开头番号即可.
async function javbusTitles(ctx, codes) {
  const out = {};
  const list = codes.filter(Boolean);
  if (!list.length) return out;
  await Promise.all(list.map(async (code) => {
    try {
      const res = await ctx.http.get("https://www.javbus.com/" + enc(code), {
        responseType: "text",   // 不加这句宿主按 JSON 解析 HTML -> 抛错 -> 静默回落, 表现为「选了日文还是中文」
        timeoutMs: 9000,
        headers: {
          "User-Agent": UA,
          "Cookie": "existmag=mag; age=verified; dv=1",
          "Accept": "text/html,application/xhtml+xml"
        }
      });
      if (res.status !== 200 || !res.data) return;
      const html = typeof res.data === "string" ? res.data : String(res.data);
      const m = /<h3>([\s\S]*?)<\/h3>/i.exec(html);
      if (!m) return;
      let t = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      // 去掉开头的番号
      t = t.replace(new RegExp("^" + code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*", "i"), "").trim();
      if (t && /[\u3040-\u309f\u30a0-\u30ff]/.test(t)) out[code] = t;
    } catch (e) {
      ctx.signal.throwIfAborted();
    }
  }));
  return out;
}

async function translateLines(ctx, lines) {
  // 每条内部先把换行压成空格: 简介原文自带 \n\n, 不压平会导致返回行数和输入对不上
  const src = lines.filter(x => x && x.trim()).map(x => String(x).replace(/\s+/g, " ").trim());
  if (!src.length) return lines;
  try {
    // 单次合并上限按 4500 字符切, 超了分批发
    const out = [];
    let start = 0;
    while (start < src.length) {
      let end = start, size = 0;
      while (end < src.length && size + src[end].length + 1 <= 4500) { size += src[end].length + 1; end++; }
      if (end === start) end = start + 1;
      const batch = src.slice(start, end);
      const q = "/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-CN&q=" + enc(batch.join("\n"));
      const res = await ctx.http.get("https://clients5.google.com" + q, { timeoutMs: 8000, headers: { "User-Agent": UA } });
      if (res.status !== 200 || !res.data) throw Error("translate http " + res.status);
      // WeBox 的 http.get 默认 responseType='json', data 已是对象; 但自定义 mock/直连时可能是字符串, 两种都兼容
      const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      let text = Array.isArray(data) ? (typeof data[0] === "string" ? data[0] : "") : "";
      if (!text) throw Error("translate empty");
      const got = text.split("\n");
      if (got.length !== batch.length) throw Error("translate line mismatch " + got.length + "/" + batch.length);
      for (const g of got) out.push(g.trim());
      start = end;
    }
    // 回填: 空行保持为空, 顺序不变
    let k = 0;
    return lines.map(x => (x && x.trim()) ? (out[k++] || x) : x);
  } catch (e) {
    ctx.signal.throwIfAborted();
    return lines;
  }
}

function enc(v) { return encodeURIComponent(String(v || "")); }

function clean(v, max) { return String(v || "").replace(/\s+/g, " ").trim().slice(0, max || 240); }
function baseSite(ctx) {
  const raw = String(ctx.settings.site || DEFAULT_SITE).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(raw)) ctx.fail("CONFIG_REQUIRED", "请填写有效站点地址");
  return ctx.url.origin(raw);
}
function timeoutMs(ctx) {
  const n = Number(ctx.settings.timeout || 15);
  return Math.round((Number.isFinite(n) ? Math.max(5, Math.min(30, n)) : 15) * 1000);
}
// 宿主 limit 是提示上限; 没给或非整数时用 fallback, 并夹在 1..BROWSE_LIMIT
function clampLimit(req, fallback) {
  const raw = Number(req && req.limit);
  const n = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : (fallback || BROWSE_LIMIT);
  return Math.max(1, Math.min(n, BROWSE_LIMIT));
}
function parsePage(ctx, cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== "string" || !/^[1-9]\d*$/.test(cursor) || Number(cursor) > 100000)
    ctx.fail("INVALID_RESPONSE", "分页游标无效");
  return Number(cursor);
}
function validateCode(ctx, value) {
  const code = String(value || "").trim().toUpperCase();
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(code) || code.length > 40)
    ctx.fail("NOT_FOUND", "番号格式无效");
  return code;
}
function resolveUrl(ctx, raw, base) {
  if (!raw || /[\r\n]/.test(String(raw))) return "";
  try {
    const url = ctx.url.resolve(String(raw).trim(), base);
    return /^https?:\/\//i.test(url) ? url : "";
  } catch (_) { return ""; }
}
async function fetchHtml(ctx, path, allow404) {
  ctx.signal.throwIfAborted();
  const base = baseSite(ctx);
  const url = ctx.url.resolve(path, base + "/");
  if (ctx.url.origin(url) !== base) ctx.fail("INVALID_RESPONSE", "链接不在当前站点内");
  let res;
  try {
    res = await ctx.http.get(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", Referer: base + "/" },
      responseType: "text", timeoutMs: timeoutMs(ctx)
    });
  } catch (e) {
    ctx.signal.throwIfAborted();
    ctx.fail("NETWORK", "MemoJav 请求失败，请检查网络后重试");
  }
  ctx.signal.throwIfAborted();
  if (res.status === 404 && allow404) return "";
  if (res.status === 429) ctx.fail("RATE_LIMITED", "请求过于频繁，请稍后重试");
  if (res.status === 401 || res.status === 403) ctx.fail("AUTH_REQUIRED", "站点拒绝访问");
  if (res.status === 404) ctx.fail("NOT_FOUND", "内容不存在或已下架");
  if (res.status < 200 || res.status >= 300) ctx.fail("NETWORK", "站点请求失败（HTTP " + res.status + "）");
  const text = String(res.data || "");
  if (/Just a moment|Attention Required|cf-chl/i.test(text)) ctx.fail("AUTH_REQUIRED", "站点要求浏览器验证");
  if (!text.trim()) ctx.fail("INVALID_RESPONSE", "站点返回空页面");
  return text;
}
function codeFromHref(href) {
  const m = /^\/video\/([A-Za-z0-9][A-Za-z0-9-]{2,40})\/?(?:[?#].*)?$/.exec(String(href || ""));
  return m ? m[1].toUpperCase() : "";
}
function parseCards(ctx, $, html) {
  const base = baseSite(ctx);
  const items = [], seen = new Set();
  const scope = $("#relative-video a.video-item").length ? $("#relative-video a.video-item") : $('a[href^="/video/"]');
  scope.each((_, el) => {
    const a = $(el), id = codeFromHref(a.attr("href"));
    if (!id || seen.has(id)) return;
    const img = a.find("img.video-poster, img").first();
    const alt = clean(img.attr("alt"), 300);
    // alt 格式: "<编号> POSTER <标题>"; 只取列表短标题
    const title = clean(alt.replace(new RegExp("^" + id + "\\s+POSTER\\s+", "i"), "") || a.find(".video-title").first().text(), LIST_TITLE_MAX);
    if (!title) return;
    seen.add(id);
    const item = { id, title, kind: "movie" };
    // 列表封面: 取 pl.jpg(800x538) 走代理缩到 330 宽, 清晰度和 missav 齐平(它是 330x222)
    // 不能用 ps.jpg —— 它只有 147x200, 手机上放大就是把马赛克摊开
    const poster = posterUrl(ctx, fullOf(resolveUrl(ctx, img.attr("data-src") || img.attr("src"), base)), LIST_POSTER_W);
    if (poster) item.poster = poster;
    // 副标题只留 "番号 • 厂商 • 女优", 原站这行就是这三段
    const subtitle = clean(a.find(".video-metadata").first().text(), 60);
    if (subtitle) item.subtitle = subtitle;
    items.push(item);
  });
  return items;
}
function parseDetail(ctx, $, html, id) {
  const base = baseSite(ctx);
  const title = clean($("#title").first().text() || $("h1").first().text(), 240);
  // 详情页海报是竖版靠左, 约占屏宽 40%; 720 宽在 3x 屏上仍有余量
  const poster = posterUrl(ctx, fullOf(resolveUrl(ctx, $('meta[property="og:image"]').attr("content"), base)), 720);
  const parts = [];
  const desc = clean($("#title-description").first().text(), 65536);
  if (desc) parts.push(desc);
  const meta = [];
  $(".details-block").each((_, el) => {
    const k = clean($(el).find("h2").first().text(), 80);
    const v = clean($(el).find("p").first().text(), 200);
    if (k && v) meta.push(k + "：" + v);
  });
  if (meta.length) parts.push(meta.join(" · "));
  const cats = [];
  $('a[href^="/categories/"]').each((_, el) => { const t = clean($(el).text(), 80); if (t && !cats.includes(t)) cats.push(t); });
  if (cats.length) parts.push("分类：" + cats.join(" / "));
  const summary = parts.join("\n\n").slice(0, 65536);
  const subtitle = meta.length ? meta.join(" · ").slice(0, 1024) : "";
  if (!title && !poster && !$('iframe[src^="/embed/"]').length)
    ctx.fail("INVALID_RESPONSE", "详情结构已变化");
  return { title, poster, summary, subtitle };
}
