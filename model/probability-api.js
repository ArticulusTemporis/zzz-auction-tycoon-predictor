/*!
 * probability-api.js — 拍卖大亨「盒值概率分布」接口
 * ============================================================================
 * 输入一场对局的已知信息（场次 + 棋盘揭示 + 线索），输出盒内总价值的概率分布：
 * 以最小分度值 unit（富豪场 = 加价步长 500,000）为步长，从起拍价 600,000 起逐档给出百分比概率。
 * 目前仅支持富豪场（数值校准仅富豪场 43 局）。
 *
 *   const P = require('./probability-api.js');
 *   const out = P.probability({
 *     venue: 'rich',                    // 目前仅 'rich'（富豪场）
 *     reveals: [                         // 棋盘揭示（与 v4 的 state.reveals 同构）
 *       { name: '封存资料·黑水基地' },                  // 完整信息：名字→目录（q/c/w/h/价 全知）
 *       { q: 'S', c: '音像文件', w: 2, h: 2 },          // 品质/品类/轮廓已知
 *       { q: 'Z', partial: true },                       // 品质已知·轮廓未知（金色格）——删掉 q 也行
 *       // 揭示可以是任意组合：只给 q / 只给 c / 只给 w,h / 任意排列组合；w,h 缺省 = 轮廓未知
 *     ],
 *     clues: [                           // 线索（两种写法都行，见下）
 *       { type: 'qualityValue', quality: 'S', value: 3860000 },
 *       { type: 'categoryCount', category: '音像文件', value: 2 },
 *       { type: 'avg', cells: 2, avg: 144542.31 },
 *       // v4 的原始线索记录也接受：
 *       { catalogId: 'stat-quality-value', params: { quality: 'S', value: 3860000 } },
 *     ],
 *     unit: 500000,                      // 可选：最小分度值（默认 500000 = 富豪场步长）
 *     sims: 20000,                       // 可选：蒙卡次数（每次调用随机采样，无 seed）
 *   });
 *
 * out = {
 *   venue:'rich', unit:500000, startBid:600000, sims:20000, n:20000,
 *   mean, quantiles:{P10,P25,P30,P50,P75,P90},
 *   bins: [ { value, from, to, count, prob, pct, pctText, cum } ... ],  // 概率条
 *   top: [...],                    // 只含 prob>0 的档
 *   board: {...},                  // 棋盘视图（items / byQuality / ascii …）
 *   ...
 * }
 *
 * 算法 = valuation.js 的 simulate（品质先验/价值盘混合/盒结构/约束替换/均价似然重采样）。
 * 本模块只做「输入归一化 + 概率分箱」。
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./valuation.js'));
  else root.PROBABILITY_API = factory(root.VALUATION);
})(typeof self !== 'undefined' ? self : this, function (V) {
  'use strict';

  /* ---------------- 场次 / 分度值 ---------------- */
  const VENUE_ALIAS = {
    rich: 'rich', newrich: 'newrich', common: 'common',
    '富豪场': 'rich', '高端场': 'rich', '新贵场': 'newrich', '大众场': 'common',
    '高': 'rich', '中': 'newrich', '低': 'common',
  };
  /* 目前只做富豪场（数值校准仅富豪场 43 局 + Emerson 配置）
     最小分度值 = 富豪场加价步长 500,000（600000 → 1100000 → 1600000 …） */
  const SUPPORTED_VENUES = ['rich'];
  const VENUE_UNITS = { rich: 500000 };
  /* 富豪场起拍价 600,000（emerson_roi_config fuhao.final_min_bid=600000 + 引导「起拍 60万」） */
  const START_BID = { rich: 600000 };
  /* 游戏加价步长（规则值，供参考） */
  const BID_STEP = { rich: 500000 };
  const VENUE_LABEL = { rich: '富豪场' };

  function normVenue(v) {
    if (v == null) return 'rich';
    const k = VENUE_ALIAS[String(v).trim()];
    if (!k) throw new Error('未知场次: ' + v + '（可用 rich/newrich/common 或 富豪场/新贵场/大众场）');
    return k;
  }

  /* ---------------- 目录 ---------------- */
  let _catalog = null;
  function catalog() {
    if (_catalog) return _catalog;
    if (typeof module !== 'undefined' && module.exports) {
      const fs = require('fs'), path = require('path');
      const p = path.join(__dirname, '..', 'catalog-trimmed.json');
      _catalog = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
    } else {
      _catalog = root.CATALOG || (root.window && root.window.CATALOG);
    }
    if (!_catalog || !_catalog.length) throw new Error('找不到目录 CATALOG（Node 需 catalog-trimmed.json，浏览器需 window.CATALOG）');
    return _catalog;
  }
  function nameMap(items) {
    const m = new Map();
    for (const it of items) if (!m.has(it.n)) m.set(it.n, it);
    return m;
  }
  function cellsOf(it) { return (it.w | 0) * (it.h | 0); }

  /* ---------------- 棋盘揭示 → 模型输入（与 v4 deriveModel 同口径） ---------------- */
  function boardValueEstimator(items) {
    const sum = {}, n = {};
    const bump = (key, p) => { sum[key] = (sum[key] || 0) + p; n[key] = (n[key] || 0) + 1; };
    for (const it of items) {
      bump('all', it.p);
      bump('q' + it.q, it.p); bump('c' + it.c, it.p); bump('qc' + it.q + it.c, it.p);
      bump('cell' + cellsOf(it), it.p); bump('qcell' + it.q + cellsOf(it), it.p);
    }
    return k => (n[k] ? sum[k] / n[k] : null);
  }
  function estimateBoardItem(meanFn, q, c, cells) {
    let v;
    if (q != null && cells != null && (v = meanFn('qcell' + q + cells)) != null) return v;
    if (q != null && c != null && (v = meanFn('qc' + q + c)) != null) return v;
    if (q != null && (v = meanFn('q' + q)) != null) return v;
    if (c != null && (v = meanFn('c' + c)) != null) return v;
    if (cells != null && (v = meanFn('cell' + cells)) != null) return v;
    return meanFn('all') || 0;
  }

  /* ---------------- 线索 → 约束 ---------------- */
  /* 简化写法：{type:'qualityValue'|'qualityCount'|'categoryValue'|'categoryCount'|'avg', ...}
     兼容 v4 原始记录：{catalogId, params}（catalogId 同 v4 的 stat-* 命名） */
  function clueToModel(cl) {
    if (!cl) return null;
    if (cl.catalogId) {
      const p = cl.params || {}, id = cl.catalogId, v = p.value;
      switch (id) {
        case 'stat-quality-value': return { qualityValue: { [p.quality]: v } };
        case 'stat-quality-count': return { qualityCount: { [p.quality]: v } };
        case 'stat-quality-avg': return { avgClue: { quality: p.quality, avg: v } };
        case 'stat-cells-avg': case 'stat-cells-avg-q': return { avgClue: { cells: p.cells, avg: v } };
        case 'stat-category-count': return { categoryCount: { [p.category]: v } };
        case 'stat-category-value': return { categoryValue: { [p.category]: v } };
        case 'stat-category-avg': return { avgClue: { category: p.category, avg: v } };
        case 'stat-cells-avg-all': return { avgClue: { perCell: v } };
        default: return null;
      }
    }
    const t = cl.type || cl.kind;
    if (t === 'qualityValue') return { qualityValue: { [cl.quality]: cl.value } };
    if (t === 'qualityCount') return { qualityCount: { [cl.quality]: cl.value } };
    if (t === 'categoryValue') return { categoryValue: { [cl.category]: cl.value } };
    if (t === 'categoryCount') return { categoryCount: { [cl.category]: cl.value } };
    if (t === 'avg') {
      const a = { avg: cl.avg != null ? cl.avg : cl.value };
      if (cl.cells != null) a.cells = cl.cells;
      if (cl.category != null) a.category = cl.category;
      if (cl.quality != null) a.quality = cl.quality;
      if (cl.total != null) a.total = cl.total;
      if (cl.perCell != null) a.perCell = cl.perCell;
      return { avgClue: a };
    }
    return null;
  }

  /* ---------------- 12×10 坐标模型：120 格填 itemId → 合并成件 → 加信息 ----------------
   * 用法：
   *   const b = P.createBoard();                 // 120 格全 null
   *   P.boardSetCell(b, x=0, y=0, 'A');          // 给坐标填 itemId（同 id 的多格 = 同一件）
   *   P.boardSetCell(b, 1, 0, 'A'); ...
   *   P.boardSetInfo(b, 'A', { q:'S', c:'音像文件', outline:true });   // 逐步加信息
   *   P.boardSetInfo(b, 'A', { name:'封存资料·黑水基地' });            // 完整信息（最优先）
   *   P.boardMerge(b)        → 把同 id 的格子合并成件（bbox / 是否填满矩形 / 形状是否已知）
   *   P.boardToReveals(b)    → 转成 probability()/boardView() 认的 reveals
   *   P.boardFromReveals(rs) → 反向：老的 reveals 列表 → 棋盘（每件分配 id，填格子）
   *
   * 也可以直接把这个棋盘当输入传给 probability()/boardView()：
   *   P.probability({ venue:'rich', board: b, clues:[...] })
   *   P.probability({ venue:'rich', board: [ ...120 个 id/null... ], items: { A:{…} }, clues:[...] })
   *
   * 重复的处理：
   *   - 同一个 id 出现在多个格子 → 归并成一件（这是正常的「合并」）
   *   - 一个格子被另一个 id 再次占用 → 视为重复揭示：两个 id 合并成一个（信息取并集）并记一条 warning
   *   - 一个 id 的格子不构成矩形（缺角）→ 仍按 bbox 合并，但 full=false（仅在 outline 明确时当形状）
   */
  function createBoard() {
    return { cols: 12, rows: 10, cells: new Array(120).fill(null), items: {}, warnings: [] };
  }
  function boardSetCell(board, x, y, id) {
    if (x < 0 || x >= 12 || y < 0 || y >= 10) throw new Error('坐标越界: ' + x + ',' + y);
    const i = y * 12 + x;
    if (id == null) { board.cells[i] = null; return board; }
    id = String(id);
    const cur = board.cells[i];
    if (cur != null && cur !== id) {
      /* 该格已属于另一件 → 重复揭示：把旧 id 并进新 id（信息并集） */
      for (let k = 0; k < board.cells.length; k++) if (board.cells[k] === cur) board.cells[k] = id;
      board.items[id] = Object.assign({}, board.items[cur] || {}, board.items[id] || {});
      delete board.items[cur];
      (board.warnings = board.warnings || []).push('格 ' + x + ',' + y + '：id ' + cur + ' 与 ' + id + ' 重叠 → 已合并为 ' + id);
    }
    board.cells[i] = id;
    return board;
  }
  /** cells: 索引数组 [i...] 或 [[x,y]...] */
  function boardSetCells(board, cells, id) {
    for (const c of cells) {
      if (Array.isArray(c)) boardSetCell(board, c[0], c[1], id);
      else boardSetCell(board, c % 12, Math.floor(c / 12), id);
    }
    return board;
  }
  function boardSetInfo(board, id, info) {
    id = String(id);
    const it = board.items[id] = Object.assign({}, board.items[id], info || {});
    if (info && info.name) {
      const cat = nameMap(catalog()).get(info.name);
      if (cat) { it.name = cat.n; it.q = cat.q; it.c = cat.c; it.w = cat.w; it.h = cat.h; it.outline = true; }
    }
    if (it.w != null && it.h != null) it.outline = true;
    return board;
  }
  /**
   * boardMerge(board) → { items:[...], warnings, count, covered }
   *   每个 item: { id, x, y, w, h, cells:[idx], filled, full, shapeKnown, q, c, name, outline }
   *   full = 该 id 的格子正好填满 bbox；shapeKnown = outline/name/w,h 有其一
   */
  function boardMerge(board) {
    const byId = new Map();
    board.cells.forEach((id, i) => { if (id != null) { if (!byId.has(id)) byId.set(id, []); byId.get(id).push(i); } });
    const out = [];
    for (const [id, idxs] of byId) {
      let minX = 99, minY = 99, maxX = -1, maxY = -1;
      for (const i of idxs) {
        const x = i % 12, y = Math.floor(i / 12);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      const meta = board.items[id] || {};
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      const full = idxs.length === bw * bh;
      const w = meta.w != null ? meta.w : bw, h = meta.h != null ? meta.h : bh;
      const shapeKnown = !!(meta.outline || meta.name || (meta.w != null && meta.h != null));
      out.push({
        id, x: minX, y: minY, w, h,
        cells: idxs, filled: idxs.length, full, shapeKnown,
        q: meta.q || null, c: meta.c || null, name: meta.name || null,
        outline: !!shapeKnown,
        highestQuality: !!meta.highestQuality, highestCell: !!meta.highestCell,
      });
      if (shapeKnown && !full) (board.warnings = board.warnings || []).push('id ' + id + '：轮廓已标但格子没填满 ' + bw + '×' + bh + ' 矩形（' + idxs.length + '/' + (bw * bh) + '）');
    }
    return { items: out, warnings: (board.warnings || []).slice(), count: out.length, covered: board.cells.filter(x => x != null).length };
  }
  function boardToReveals(board) {
    const m = boardMerge(board);
    return m.items.map(it => {
      if (it.name) return { x: it.x, y: it.y, name: it.name };
      if (it.shapeKnown) return { x: it.x, y: it.y, w: it.w, h: it.h, q: it.q, c: it.c };
      return { x: it.x, y: it.y, q: it.q, c: it.c, partial: true };
    });
  }
  function boardFromReveals(reveals) {
    const b = createBoard();
    (reveals || []).forEach((r, k) => {
      if (!r) return;
      const id = r.id != null ? String(r.id) : ('r' + k);
      if (r.name) {
        boardSetInfo(b, id, { name: r.name });
        const cat = nameMap(catalog()).get(r.name);
        const w = cat ? cat.w : (r.w || 1), h = cat ? cat.h : (r.h || 1);
        for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) if (r.x != null && r.y != null) boardSetCell(b, r.x + dx, r.y + dy, id);
        return;
      }
      const shape = !r.partial && r.w && r.h;
      boardSetInfo(b, id, { q: r.q || null, c: r.c || null, outline: !!shape, ...(shape ? { w: r.w, h: r.h } : {}) });
      if (shape) { for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) if (r.x != null && r.y != null) boardSetCell(b, r.x + dx, r.y + dy, id); }
      else if (r.x != null && r.y != null) boardSetCell(b, r.x, r.y, id);
    });
    return b;
  }

  /* ---------------- records 平铺记录（每格一行）→ board + clues ----------------
   * 例：一行 = 一个坐标格（Locationx/Locationy/Id/Quality/Category/Name/ShapeKnown）
   *   同 Id 的多行 = 同一件的各格（合并成件）
   *   无 Id 的行 = 聚合线索（Averageprice / Totalprice / Totalquantity …）
   * → { board, clues, warnings }
   */
  function cleanStr(v) {
    if (v == null) return '';
    return String(v).trim().replace(/^['"‘’“”]+|['"‘’“”]+$/g, '').trim();
  }
  function trueish(v) { return v === true || v === 'True' || v === 'true' || v === 1 || v === '1'; }
  function numOrNull(v) { if (v == null) return null; const s = String(v).replace(/[,\s]/g, ''); if (!s) return null; const n = +s; return Number.isFinite(n) ? n : null; }

  function fromRecords(records) {
    const board = createBoard();
    const clues = [];
    const warnings = [];
    const rows = Array.isArray(records) ? records : [];
    const ownerOf = r => cleanStr(r.Owner != null && r.Owner !== '' ? r.Owner : r.Id);
    /* 1) 棋盘段：Owner + Locationx/Locationy（Owner 可重复 = 同一件的各格；Id 作兼容别名） */
    for (const r of rows) {
      if (!r) continue;
      const owner = ownerOf(r), x = numOrNull(r.Locationx), y = numOrNull(r.Locationy);
      if (owner && x != null && y != null) boardSetCell(board, x, y, owner);
    }
    /* 2) 信息段：同 Owner 的任意一行填了 Quality/Category/Name/ShapeKnown */
    for (const r of rows) {
      if (!r) continue;
      const owner = ownerOf(r); if (!owner) continue;
      const patch = {};
      const q = cleanStr(r.Quality).toUpperCase(); if (q && 'CBASZ'.indexOf(q) >= 0) patch.q = q;
      const c = cleanStr(r.Category); if (c) patch.c = c;
      const nm = cleanStr(r.Name); if (nm) patch.name = nm;
      if (r.ShapeKnown != null && r.ShapeKnown !== '') patch.outline = trueish(r.ShapeKnown);
      if (r.Highestquality != null && r.Highestquality !== '') patch.highestQuality = trueish(r.Highestquality);
      if (r.Highestcell != null && r.Highestcell !== '') patch.highestCell = trueish(r.Highestcell);
      boardSetInfo(board, owner, patch);
    }
    /* Highestquality:true = 这件是箱内最高品质 → 比它品质更高的件数=0（硬约束） */
    const Q_ORDER = ['Z', 'S', 'A', 'B', 'C'];
    for (const id in board.items) {
      const m = board.items[id];
      if (m.highestQuality && m.q) {
        const idx = Q_ORDER.indexOf(m.q);
        if (idx > 0) for (let k = 0; k < idx; k++) clues.push({ type: 'qualityCount', quality: Q_ORDER[k], value: 0 });
      }
      if (m.highestCell) warnings.push('Highestcell 标记（最多占格）模型未接入，已记录未用');
    }
    /* 3) 价格段 + 线索段：无 Owner 的行（条件 = Quality / Category / Conditioncell / Highestquality / Highestcell） */
    for (const r of rows) {
      if (!r) continue;
      if (ownerOf(r)) continue;
      const q = cleanStr(r.Quality).toUpperCase();
      const c = cleanStr(r.Category);
      const condCell = numOrNull(r.Conditioncell);
      const perCell = numOrNull(r.Everycellprice != null && r.Everycellprice !== '' ? r.Everycellprice : r.Everysquareprice);
      const condHQ = trueish(r.Highestquality), condHC = trueish(r.Highestcell);
      if (!q && !c && condCell == null && perCell == null && !condHQ && !condHC) continue;
      const ap = numOrNull(r.Averageprice != null && r.Averageprice !== '' ? r.Averageprice : r.Average);
      const tp = numOrNull(r.Totalprice);
      const tq = numOrNull(r.Totalquantity);
      const totCell = numOrNull(r.Totalcell != null && r.Totalcell !== '' ? r.Totalcell : (r.Totalsquare != null && r.Totalsquare !== '' ? r.Totalsquare : r.Occupation));
      const avgCell = numOrNull(r.Averagesquare);
      /* 条件：Conditioncell（占格条件）优先；其次 Category；再次 Quality（同 avgClueWeight 的取值顺序） */
      if (condCell != null) {
        if (ap != null) clues.push({ type: 'avg', cells: condCell, avg: ap });
        if (tp != null) warnings.push('Conditioncell 条件 + Totalprice：模型未接入');
        if (tq != null) warnings.push('Conditioncell 条件 + Totalquantity：模型未接入');
        if ((q || c) && ap != null) warnings.push('Conditioncell 与 Quality/Category 同给：只按 Conditioncell 处理');
      } else if (condHQ || condHC) {
        warnings.push((condHQ ? 'Highestquality' : 'Highestcell') + ' 条件下的统计（' + [ap != null ? 'Averageprice' : '', tp != null ? 'Totalprice' : '', tq != null ? 'Totalquantity' : '', totCell != null ? 'Totalcell' : ''].filter(Boolean).join('/') + '）模型未接入，已记录未用');
      } else {
        if (q && c) warnings.push('Quality+Category 双条件暂未支持：按 Category 处理（Quality 忽略）');
        if (ap != null) { const a = { avg: ap }; if (c) a.category = c; if (q) a.quality = q; clues.push({ type: 'avg', ...a }); }
        if (tp != null) { if (c) clues.push({ type: 'categoryValue', category: c, value: tp }); else clues.push({ type: 'qualityValue', quality: q, value: tp }); }
        if (tq != null) { if (c) clues.push({ type: 'categoryCount', category: c, value: tq }); else clues.push({ type: 'qualityCount', quality: q, value: tq }); }
      }
      if (perCell != null) {
        if (!c && !q && condCell == null) clues.push({ type: 'avg', perCell });
        else if (!c && !q && condCell != null) warnings.push('Everycellprice + Conditioncell：分占格每格均价模型未接入');
        else warnings.push('Everycellprice（分品类/品质的每格均价）模型未接入，已记录未用');
      }
      if (totCell != null) warnings.push('Totalcell（总占格）模型未接入，已记录未用');
      if (avgCell != null) warnings.push('Averagesquare（平均占格）模型未接入，已记录未用');
    }
    /* 品类名不在目录里 → 提示（目录 6 类：工业物资/音像文件/日用服饰/战术装备/珠宝饰品/收藏纪念） */
    const cats = new Set(catalog().map(x => x.c));
    const badCats = new Set();
    for (const r of rows) { if (!r) continue; const c = cleanStr(r.Category); if (c && !cats.has(c)) badCats.add(c); }
    for (const c of badCats) warnings.push('未知品类「' + c + '」——不在目录 6 类里，涉及它的统计线索会失效');
    return { board, clues, warnings };
  }

  /** 从 input 取 reveals：支持 input.reveals，或 input.board（棋盘对象 / 120 数组 + input.items），或 input.records */
  function getReveals(input) {
    if (!input) return [];
    if (input.records) return boardToReveals(fromRecords(input.records).board);
    if (input.board || input.cells) {
      let board;
      if (input.board && !Array.isArray(input.board)) board = input.board;
      else board = { cols: 12, rows: 10, cells: (input.board || input.cells).slice(), items: input.items || {}, warnings: [] };
      return boardToReveals(board);
    }
    return input.reveals || [];
  }

  /* ---------------- 输入 → 估值模型入参 ---------------- */
  function buildModel(input) {
    const items = catalog();
    const nm = nameMap(items);
    const reveals = getReveals(input);
    const namedCats = [];
    for (const r of reveals) {
      if (r && r.name) {
        const c = nm.get(r.name);
        if (c) namedCats.push(c);
      }
    }
    const revealedIds = namedCats.map(c => c.i);
    const revealedValue = namedCats.reduce((s, c) => s + c.p, 0);
    const revealedCells = namedCats.reduce((s, c) => s + cellsOf(c), 0);
    const revealedCount = namedCats.length;

    const meanFn = boardValueEstimator(items);
    const boardQ = {}, boardC = {}, boardValueByQ = {}, boardValueByCat = {};
    let boardCells = 0, boardCount = 0, boardValue = 0;
    for (const r of reveals) {
      if (!r || r.name) continue;
      boardCount++;
      const cells = r.partial ? null : (r.w && r.h ? r.w * r.h : null);
      if (cells) boardCells += cells;
      const v = estimateBoardItem(meanFn, r.q || null, r.c || null, cells);
      boardValue += v;
      if (r.q) { boardQ[r.q] = (boardQ[r.q] || 0) + 1; boardValueByQ[r.q] = (boardValueByQ[r.q] || 0) + v; }
      if (r.c) { boardC[r.c] = (boardC[r.c] || 0) + 1; boardValueByCat[r.c] = (boardValueByCat[r.c] || 0) + v; }
    }

    const constraints = {}, avgClues = [];
    const qv = {}, qc = {}, cvv = {}, cc = {};
    const clueSource = (input.clues || []).concat(input.records ? fromRecords(input.records).clues : []);
    for (const cl of clueSource) {
      const m = clueToModel(cl); if (!m) continue;
      if (m.qualityValue) Object.assign(qv, m.qualityValue);
      if (m.qualityCount) { for (const k in m.qualityCount) qc[k] = (qc[k] || 0) + m.qualityCount[k]; }
      if (m.categoryValue) Object.assign(cvv, m.categoryValue);
      if (m.categoryCount) { for (const k in m.categoryCount) cc[k] = (cc[k] || 0) + m.categoryCount[k]; }
      if (m.avgClue) avgClues.push(m.avgClue);
    }
    /* 直接传 constraints / avgClues（高级用法） */
    if (input.constraints) {
      for (const k of ['qualityValue', 'qualityCount', 'categoryValue', 'categoryCount']) {
        if (input.constraints[k]) Object.assign(k === 'qualityValue' ? qv : k === 'qualityCount' ? qc : k === 'categoryValue' ? cvv : cc, input.constraints[k]);
      }
    }
    if (Array.isArray(input.avgClues)) avgClues.push(...input.avgClues);

    /* 已揭示 / 棋盘半揭示件 从线索里扣掉 */
    for (const cat of namedCats) {
      if (qv[cat.q] != null) qv[cat.q] -= cat.p;
      if (qc[cat.q] != null) qc[cat.q] -= 1;
      if (cvv[cat.c] != null) cvv[cat.c] -= cat.p;
      if (cc[cat.c] != null) cc[cat.c] -= 1;
    }
    for (const q in boardQ) {
      if (qc[q] != null) qc[q] -= boardQ[q];
      if (qv[q] != null) qv[q] -= (boardValueByQ[q] || 0);
    }
    for (const c in boardC) {
      if (cc[c] != null) cc[c] -= boardC[c];
      if (cvv[c] != null) cvv[c] -= (boardValueByCat[c] || 0);
    }
    for (const [obj, target] of [[qv, 'qualityValue'], [qc, 'qualityCount'], [cvv, 'categoryValue'], [cc, 'categoryCount']]) {
      for (const k in obj) {
        const vv = obj[k];
        /* qualityCount 允许 0（例如「最高品质=S」⇒ Z 级件数=0），其它 >0 才成立 */
        if (vv > 0 || (target === 'qualityCount' && vv === 0)) (constraints[target] = constraints[target] || {})[k] = vv;
      }
    }
    return {
      revealedIds, revealedValue: revealedValue + boardValue,
      revealedCells: revealedCells + boardCells,
      revealedCount: revealedCount + boardCount,
      constraints, avgClues,
    };
  }

  /* ---------------- 棋盘视图（给前端 / agent 渲染用，纯数据） ---------------- */
  /**
   * boardView(input) → 把 reveals 归一化成一块可展示的棋盘模型
   *   每件: { x,y,w,h, cells, partial, q, c, name, identified, value, estValue,
   *           known:{q,c,shape,value} }
   *   x/y 有则带上（原样）；缺省为 null（此时不出 ascii 网格）
   *   还含 byQuality / byCategory 汇总 + 覆盖格数
   */
  function boardView(input) {
    input = input || {};
    const items = catalog();
    const nm = nameMap(items);
    const meanFn = boardValueEstimator(items);
    const reveals = getReveals(input);
    const list = [];
    const byQuality = {}, byCategory = {};
    let coveredVis = 0, shapeCells = 0, identified = 0, valueKnown = 0;
    for (const r of reveals) {
      if (!r) continue;
      const cat = r.name ? nm.get(r.name) : null;
      const q = cat ? cat.q : (r.q || null);
      const c = cat ? cat.c : (r.c || null);
      /* 完整信息（名字命中目录）→ 形状按目录；否则按传入 w/h；缺 w/h=部分揭示（1 格） */
      const partial = cat ? false : (!!r.partial || r.w == null || r.h == null);
      const w = cat ? cat.w : (partial ? 1 : r.w);
      const h = cat ? cat.h : (partial ? 1 : r.h);
      const cells = partial ? null : w * h;
      const est = cat ? cat.p : estimateBoardItem(meanFn, q, c, cells);
      const it = {
        x: r.x != null ? r.x : null, y: r.y != null ? r.y : null,
        w, h, cells, partial,
        q, c,
        name: cat ? cat.n : (r.name || null),
        identified: !!cat,
        value: cat ? cat.p : null,          // 完整信息 → 精确价值
        estValue: Math.round(est),           // 半揭示 → 目录分组均价估计
        known: { q: !!q, c: !!c, shape: !partial, value: !!cat },
      };
      /* 状态文字：游戏里揭示可以是任意组合 —— 品质 / 轮廓 / 品类 / 完整信息
         例：品质已知但轮廓未知（金色格子）= '品质S'；轮廓已知、品质未知 = '轮廓' */
      if (cat) it.state = '完整信息';
      else {
        const bits = [];
        if (!partial) bits.push('轮廓 ' + w + '×' + h);
        if (q) bits.push('品质 ' + q);
        if (c) bits.push('品类 ' + c);
        it.state = bits.length ? bits.join(' · ') : '未知格';
      }
      list.push(it);
      coveredVis += partial ? 1 : cells;
      if (cells) shapeCells += cells;
      if (cat) { identified++; valueKnown += cat.p; }
      const qk = q || '?', ck = c || '?';
      (byQuality[qk] = byQuality[qk] || { count: 0, cells: 0, estValue: 0 });
      byQuality[qk].count++; byQuality[qk].cells += (partial ? 0 : cells); byQuality[qk].estValue += it.estValue;
      (byCategory[ck] = byCategory[ck] || { count: 0, cells: 0, estValue: 0 });
      byCategory[ck].count++; byCategory[ck].cells += (partial ? 0 : cells); byCategory[ck].estValue += it.estValue;
    }
    const view = {
      cols: 12, rows: 10,
      items: list,
      count: list.length,
      covered: coveredVis,          // 被揭示件覆盖的格子数（partial 按 1 格）
      shapeCells,                   // 已知轮廓的格子数
      identified,                   // 完整信息件数
      valueKnown,                   // 完整信息件的精确价值合计
      byQuality, byCategory,
    };
    view.ascii = boardAscii(view);
    return view;
  }

  /**
   * boardAscii(view) → 10 行 × 12 列文字棋盘（需要每件有 x,y）
   * 图例（揭示可以任意组合）:
   *   Z S A B C = 品质已知 + 轮廓已知
   *   z s a b c = 品质已知但轮廓未知（金色格只亮品质色，不知道占几格）
   *   #         = 轮廓已知、品质未知
   *   +         = 只有品类已知（品质/轮廓未知）
   *   ?         = 什么都不知道的占位格
   *   .         = 未揭示
   */
  function boardAscii(view) {
    const withPos = view.items.filter(it => it.x != null && it.y != null);
    if (!withPos.length) return null;
    const grid = Array.from({ length: view.rows }, () => new Array(view.cols).fill('.'));
    for (const it of withPos) {
      if (it.partial) {
        const ch = it.q ? it.q.toLowerCase() : (it.c ? '+' : '?');
        if (it.y >= 0 && it.y < view.rows && it.x >= 0 && it.x < view.cols) grid[it.y][it.x] = ch;
        continue;
      }
      const ch = it.q || '#';
      for (let dy = 0; dy < it.h; dy++) for (let dx = 0; dx < it.w; dx++) {
        const yy = it.y + dy, xx = it.x + dx;
        if (yy >= 0 && yy < view.rows && xx >= 0 && xx < view.cols) grid[yy][xx] = ch;
      }
    }
    return grid.map(row => row.join('')).join('\n');
  }

  /* ---------------- 剩余未知件的「品质构成」概率 ----------------
   * 对每个蒙卡样本，记录「剩余未揭示件」的品质多重集（如 'ZAA'、'ZZA'）→ 概率表。
   * 例：已知 1 件 Z、还剩 2-3 件未知 → 输出 ZAA / ZZA … 各占多少概率。
   * 返回 { venue, sims, patterns:[{pattern, n, q:{Z:1,A:2}, prob, pct, pctText}], meanCount }
   * patterns 按概率降序。
   */
  function outcomeDistribution(input, opts) {
    opts = opts || {}; input = input || {};
    const venue = normVenue(input.venue);
    if (!SUPPORTED_VENUES.includes(venue)) throw new Error('当前只支持富豪场（rich）');
    const sims = opts.sims != null ? opts.sims : (input.sims != null ? input.sims : 20000);
    const items = catalog();
    const m = buildModel(input);
    const rng = V.makeRng(Math.floor(Math.random() * 0x7fffffff));
    const revealedSet = new Set(m.revealedIds);
    const pool = m.revealedIds.length ? items.filter(it => !revealedSet.has(it.i)) : items;
    const sampler = V.buildSampler(pool, venue);
    const alpha = V.ALPHA[venue] != null ? V.ALPHA[venue] : 0.65;
    const plateSamplers = {
      low: V.buildSamplerPrior(pool, V.PLATES.low, alpha),
      mid: V.buildSamplerPrior(pool, V.PLATES.mid, alpha),
      high: V.buildSamplerPrior(pool, V.PLATES.high, alpha),
    };
    const counts = new Map();
    let total = 0, nSum = 0;
    for (let s = 0; s < sims; s++) {
      const box = V.simulateBox({
        sampler, venue, rng, constraints: m.constraints,
        preCells: m.revealedCells, revealedCount: m.revealedCount, plateSamplers,
      });
      const w = V.avgClueWeight(box, m.avgClues);
      if (!(w > 0)) continue;
      const cnt = {};
      for (const it of box.items) cnt[it.q] = (cnt[it.q] || 0) + 1;
      const pattern = ['Z', 'S', 'A', 'B', 'C'].filter(q => cnt[q]).map(q => q.repeat(cnt[q])).join('');
      const rec = counts.get(pattern) || { pattern, n: box.items.length, q: cnt, w: 0 };
      rec.w += w;
      counts.set(pattern, rec);
      total += w; nSum += box.items.length * w;
    }
    const patterns = [...counts.values()]
      .map(x => ({ pattern: x.pattern, n: x.n, q: x.q, prob: x.w / total, pct: +(x.w / total * 100).toFixed(4), pctText: (x.w / total * 100).toFixed(2) + '%', _w: x.w }))
      .sort((a, b) => b._w - a._w)
      .map(({ _w, ...rest }) => rest);
    return { venue, venueLabel: VENUE_LABEL[venue], sims, patterns, meanCount: nSum / total };
  }

  /* ---------------- 主接口：概率分布 ---------------- */
  /**
   * probability(input) → 概率分布表（按 unit 分箱）
   * 输入见文件头注释。返回：
   *   { venue, venueLabel, unit, bidStep, sims, seed, n, mean, quantiles, bins, top, ... }
   */
  function probability(input) {
    input = input || {};
    const venue = normVenue(input.venue);
    if (!SUPPORTED_VENUES.includes(venue)) throw new Error('当前只支持富豪场（rich）——数值校准仅富豪场 43 局；新贵/大众暂未校准');
    const unit = Math.max(1, Math.round(input.unit != null ? input.unit : VENUE_UNITS[venue]));
    const sims = input.sims != null ? input.sims : 20000;
    /* 蒙卡随机数起点：每次调用自动随机，不接受也不回报 seed（seed 对使用者没有意义） */
    const seed = Math.floor(Math.random() * 0x7fffffff);
    const items = catalog();
    const m = buildModel(input);

    const r = V.simulate({
      items, venue, sims, seed,
      revealed: m.revealedIds, revealedValue: m.revealedValue, revealedCells: m.revealedCells,
      revealedCount: m.revealedCount, constraints: m.constraints, avgClues: m.avgClues,
    });
    const values = r.samples;

    /* 分箱：以起拍价 startBid 为原点、每档宽 unit（起点不对齐 unit 的整数倍——
       富豪 600000 起拍、500000 步长 → 600000, 1100000, 1600000 …）。
       value = 档下界，覆盖 [value, value+unit)；起拍价以下的概率单独记在 belowStart */
    const startBid = input.startBid != null ? input.startBid : START_BID[venue];
    let maxV = 0, sumV = 0;
    for (const v of values) { if (v > maxV) maxV = v; sumV += v; }
    const topIdx = Math.max(0, Math.floor((maxV - startBid) / unit));
    const counts = new Float64Array(topIdx + 1);
    let below = 0;
    for (const v of values) {
      if (v < startBid) { below++; continue; }
      const b = Math.min(topIdx, Math.floor((v - startBid) / unit));
      counts[b]++;
    }
    const n = values.length;
    const bins = [];
    let cum = below / n;          // cum = P(V < to)，起点含「起拍价以下」
    for (let b = 0; b <= topIdx; b++) {
      const cnt = counts[b];
      const prob = cnt / n;
      cum += prob;
      const from = startBid + b * unit;
      bins.push({
        value: from, from, to: from + unit,
        count: cnt, prob: +prob.toFixed(6),
        pct: +(prob * 100).toFixed(4),
        pctText: (prob * 100).toFixed(2) + '%',
        cum: +cum.toFixed(6),
      });
    }
    /* 去掉尾部全 0 的档 */
    while (bins.length > 1 && bins[bins.length - 1].count === 0) bins.pop();

    /* 均值 / 分位 */
    const sorted = values.slice().sort((a, b) => a - b);
    const q = p => { const idx = (sorted.length - 1) * p; const lo = Math.floor(idx), hi = Math.ceil(idx); return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo); };
    const quantiles = { P10: q(0.1), P25: q(0.25), P30: q(0.3), P50: q(0.5), P60: q(0.6), P70: q(0.7), P75: q(0.75), P80: q(0.8), P90: q(0.9) };
    const toBin = v => startBid + Math.max(0, Math.floor((v - startBid) / unit)) * unit;

    return {
      venue, venueLabel: VENUE_LABEL[venue],
      unit, bidStep: BID_STEP[venue], startBid,
      sims, n,
      mean: sumV / n,
      belowStart: +(below / n).toFixed(6), belowStartPct: +(below / n * 100).toFixed(4),
      quantiles,
      quantilesBins: Object.fromEntries(Object.entries(quantiles).map(([k, v]) => [k, toBin(v)])),
      bins,
      top: bins.filter(b => b.count > 0),
      revealed: { ids: m.revealedIds, value: m.revealedValue, cells: m.revealedCells, count: m.revealedCount },
      board: boardView(input),
      constraints: m.constraints, avgClues: m.avgClues,
      warnings: input.records ? fromRecords(input.records).warnings : [],
      degenerateRate: r.degenerateRate,
      platePosterior: r.platePosterior,     // 盘型后验 {low,mid,high}
      bids: r.bids,                         // h1_recommended / h2_stoploss / terry
    };
  }

  /* ---------------- 概率查询辅助 ---------------- */
  /** 价格 p 所在档的概率（0~1） */
  function probAt(out, p) {
    const b = out.bins.find(x => p >= x.from && p < x.to);
    return b ? b.prob : 0;
  }
  /** 累积概率 P(V < p) */
  function cdf(out, p) {
    const first = out.bins[0];
    if (!first) return out.belowStart || 0;
    if (p <= first.from) return out.belowStart || 0;
    const b = out.bins.find(x => p >= x.from && p < x.to);
    if (!b) return 1;
    return b.cum - b.prob;
  }
  /** 某价位上「至少值这么多」的概率 P(V ≥ p) */
  function probAtLeast(out, p) {
    return 1 - cdf(out, p);
  }

  /** 文字表（终端/日志可读）：每行 "value  pct%" */
  function formatTable(out, opts) {
    opts = opts || {};
    const rows = (opts.all ? out.bins : out.top).filter(b => opts.all || b.count > 0);
    const head = `场次 ${out.venueLabel || out.venue} · 起拍 ${out.startBid} · 分度值 ${out.unit} · 均值 ${Math.round(out.mean)} · P50 ${Math.round(out.quantiles.P50)}` + (out.belowStart ? ` · 起拍价以下 ${(out.belowStart * 100).toFixed(2)}%` : '');
    const lines = rows.map(b => `${String(b.value).padStart(9)} → ${b.pctText}`);
    return [head, ...lines].join('\n');
  }

  return {
    VENUE_UNITS, START_BID, BID_STEP, VENUE_LABEL, catalog, buildModel, probability,
    boardView, boardAscii, probAt, cdf, probAtLeast, formatTable, clueToModel,
    outcomeDistribution,
    createBoard, boardSetCell, boardSetCells, boardSetInfo, boardMerge, boardToReveals, boardFromReveals,
    fromRecords,
  };
});
