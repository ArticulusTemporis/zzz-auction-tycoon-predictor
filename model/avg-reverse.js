/*!
 * avg-reverse.js — 拍卖大亨「平均单价」反推模块（纯 JS，无依赖，浏览器/Node 通用）
 * ---------------------------------------------------------------------------
 * 线索形如「所有占格恰好为2格的藏品，其平均单价价值为144,542.31」。
 * 平均价 avg = 总价 T / 件数 n，T 必为整数（藏品价格全整数）。
 *
 * 反推算法：
 *   1) 给定 avg，枚举 n∈[1,nMax]：若 |avg×n − round(avg×n)| ≤ 0.005×n
 *      （两位小数舍入误差容差），则 T = round(avg×n) 可行；
 *   2) 在目录分组（占格N格 / 某品类 / 某品质 / 品类×轮廓）中枚举
 *      「n 件、价格和恰为 T」的多重组合（盲盒允许重复藏品）；
 *   3) 结合已揭示件（mustInclude/mustExclude）与其他线索（品质件数/品质总价）
 *      后过滤，解空间唯一即锁定组合。
 *
 * 另提供 identifyCandidateGroup()：识别「所有藏品平均价值」（珍贵线索候选面板
 * 底部）是否为固定目录组均价 —— 直播实证该值与盒内无关（目录陷阱，信息量≈0）。
 *
 * 数据: research/catalog-trimmed.json 355件 {i,n,c,q,p,w,h,v}
 * 实测: price gcd = 50（内部按 1/50 缩放做位集 DP，提速 50 倍）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AVG_REVERSE = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- 基础工具 ---------------- */

  /** 解析线索里的均价："144,542.31" / "102.28K" / 144542.31 → number | null */
  function parseAvg(s) {
    if (typeof s === 'number') return isFinite(s) ? s : null;
    if (typeof s !== 'string') return null;
    let t = s.trim().replace(/[,，\s]/g, '');
    let mult = 1;
    if (/k$/i.test(t)) { mult = 1e3; t = t.slice(0, -1); }
    else if (/w$/i.test(t)) { mult = 1e4; t = t.slice(0, -1); }
    else if (/m$/i.test(t)) { mult = 1e6; t = t.slice(0, -1); }
    const v = parseFloat(t);
    return isFinite(v) ? v * mult : null;
  }

  /** 解析总价："3,860,000" / "920.5K" → number | null */
  function parseTotal(s) { return parseAvg(s); }

  const cellsOf = (it) => (it.w | 0) * (it.h | 0);

  function gcd(a, b) { return b ? gcd(b, a % b) : a; }

  /* ---------------- 目录索引 ---------------- */

  /**
   * buildIndex(items) → 索引对象。
   * items: catalog-trimmed.json 数组 [{i,n,c,q,p,w,h,v}]
   */
  function buildIndex(items) {
    let g = 0;
    for (const it of items) g = gcd(g, it.p);
    const idx = {
      items, gcd: g || 1,
      byCells: {}, byCategory: {}, byQuality: {}, byCategoryQuality: {},
      byCategoryOutline: {},   // key: `${c}|${w}x${h}`
      groupAverages: []        // 所有 (品类×品质×轮廓) 组的均价（目录陷阱识别用）
    };
    for (const it of items) {
      const k = String(cellsOf(it));
      (idx.byCells[k] = idx.byCells[k] || []).push(it);
      (idx.byCategory[it.c] = idx.byCategory[it.c] || []).push(it);
      (idx.byQuality[it.q] = idx.byQuality[it.q] || []).push(it);
      const cq = it.c + '|' + it.q;
      (idx.byCategoryQuality[cq] = idx.byCategoryQuality[cq] || []).push(it);
      const co = it.c + '|' + it.w + 'x' + it.h;
      (idx.byCategoryOutline[co] = idx.byCategoryOutline[co] || []).push(it);
    }
    // 目录组均价表（品类×品质×轮廓 及其边缘组合），用于识别候选面板均价
    const push = (key, grp) => {
      if (!grp || !grp.length) return;
      const sum = grp.reduce((s, it) => s + it.p, 0);
      idx.groupAverages.push({
        key, count: grp.length, sum,
        avg: sum / grp.length,
        items: grp
      });
    };
    for (const c of Object.keys(idx.byCategory))
      for (const q of ['C', 'B', 'A', 'S', 'Z'])
        push(`品类=${c} 品质=${q}`, idx.byCategoryQuality[c + '|' + q]);
    for (const c of Object.keys(idx.byCategory)) push(`品类=${c}`, idx.byCategory[c]);
    for (const q of ['C', 'B', 'A', 'S', 'Z']) push(`品质=${q}`, idx.byQuality[q]);
    for (const key of Object.keys(idx.byCategoryOutline)) {
      const [c, wh] = key.split('|');
      push(`品类=${c} 轮廓=${wh}`, idx.byCategoryOutline[key]);
    }
    for (const k of Object.keys(idx.byCells)) push(`占格=${k}`, idx.byCells[k]);
    return idx;
  }

  /**
   * 按条件筛选分组。filter: {cells, category, quality, outline:"w×h"}
   */
  function filterPool(index, filter) {
    filter = filter || {};
    let pool = index.items;
    if (filter.cells != null) pool = index.byCells[String(filter.cells)] || [];
    if (filter.category) pool = pool.filter(it => it.c === filter.category);
    if (filter.quality) pool = pool.filter(it => it.q === filter.quality);
    if (filter.outline) pool = pool.filter(it => it.w + 'x' + it.h === filter.outline);
    return pool;
  }

  /**
   * identifyCandidateGroup(index, avg, tolAbs) → 匹配的目录组列表。
   * 直播实证：「所有藏品平均价值」（珍贵线索候选面板底部）= 固定目录组均价，
   * 与盒内实物无关 → 若匹配成功，该数值信息量≈0（目录陷阱）。
   * tolAbs: 均价绝对容差（默认 0.005，即两位小数精确匹配）。
   */
  function identifyCandidateGroup(index, avg, tolAbs) {
    if (avg == null) return [];
    tolAbs = tolAbs == null ? 0.005 : tolAbs;
    return index.groupAverages
      .filter(g => Math.abs(g.avg - avg) <= tolAbs)
      .sort((a, b) => Math.abs(a.avg - avg) - Math.abs(b.avg - avg));
  }

  /* ---------------- 可行 (n, T) 枚举 ---------------- */

  /**
   * feasibleTotals(avg, nMax, conv) → [{n, T, err, conv}]
   * avg 显示保留两位小数。两种显示口径都考虑：
   *   'round' 四舍五入: |avg − T/n| ≤ 0.005 ⇒ |avg×n − T| ≤ 0.005×n
   *   'trunc' 向下截断: avg ≤ T/n < avg+0.01 ⇒ 0 ≤ T − avg×n < 0.01×n
   *   'both'  (默认) 两种都接受，分别标 conv。
   */
  function feasibleTotals(avg, nMax, conv) {
    nMax = nMax || 60;
    conv = conv || 'both';
    const out = [];
    const push = (n, T, err, c) => {
      if (T < 1) return;
      if (out.some(o => o.n === n && o.T === T)) return;
      out.push({ n, T, err, conv: c });
    };
    for (let n = 1; n <= nMax; n++) {
      const raw = avg * n;
      if (conv === 'round' || conv === 'both') {
        const T = Math.round(raw);
        const err = Math.abs(raw - T);
        if (err <= 0.005 * n + 1e-9) push(n, T, err, 'round');
      }
      if (conv === 'trunc' || conv === 'both') {
        const T = Math.ceil(raw - 1e-9);
        const err = T - raw;
        if (err >= -1e-9 && err < 0.01 * n - 1e-9) push(n, T, err, 'trunc');
      }
    }
    return out;
  }

  /* ---------------- 组合枚举核心（多重集子集和） ---------------- */

  /* ---------------- 位集 DP 表 + 引导式枚举（精确、无死分支） ---------------- */

  /**
   * buildDpTable(groups, n, T, scale) → dp[0..M][0..n] 位集
   * dp[i][k] = 用 groups[i..M-1] 恰好 k 件可凑出的价格和集合（按 1/scale 缩放）。
   * dp[i][k] = OR_{c=0..min(k,mult_i)} ( dp[i+1][k-c] << c·p_i )
   */
  function buildDpTable(groups, n, T, scale) {
    const tS = Math.round(T / scale);
    const words = (tS >> 5) + 1;
    const M = groups.length;
    const dp = new Array(M + 1);
    dp[M] = new Array(n + 1);
    for (let k = 0; k <= n; k++) dp[M][k] = new Uint32Array(words);
    dp[M][0][0] = 1;
    for (let i = M - 1; i >= 0; i--) {
      const pS = Math.round(groups[i].p / scale);
      const m = groups[i].mult === Infinity ? n : Math.min(groups[i].mult, n);
      dp[i] = new Array(n + 1);
      for (let k = 0; k <= n; k++) {
        const row = new Uint32Array(words);
        // c = 0
        row.set(dp[i + 1][k]);
        // c = 1..min(k, m)
        for (let c = 1; c <= Math.min(k, m); c++) {
          const shift = c * pS;
          if (shift > tS) break;
          const src = dp[i + 1][k - c];
          const wShift = shift >> 5, bShift = shift & 31;
          for (let w = words - 1; w >= wShift; w--) {
            const lo = src[w - wShift] << bShift;
            const hi = bShift ? (src[w - wShift - 1] >>> (32 - bShift)) : 0;
            row[w] |= (lo | hi) >>> 0;
          }
        }
        dp[i][k] = row;
      }
    }
    dp.tS = tS; dp.words = words; dp.scale = scale;
    return dp;
  }

  function bitTest(dpTable, row, s) {
    if (s < 0 || s > dpTable.tS) return false;
    return ((row[s >> 5] >>> (s & 31)) & 1) === 1;
  }

  /**
   * enumerateSolutions({pool, n, T, allowRepeat, mustInclude, mustExclude,
   *                     qualitySum, qualityCount, maxSolutions, nodeBudget})
   *   pool          物品数组（已按线索分组）
   *   n             件数
   *   T             总价（整数）
   *   allowRepeat   true=盲盒可重复同一藏品（社区模型口径，默认）；false=每件至多1件
   *   mustInclude   必含的物品 id 数组（棋盘已揭示件，先扣减）
   *   mustExclude   必不含的物品 id 数组
   *   qualitySum    {S: 3860000} 组合内各品质价格和的硬约束
   *   qualityCount  {S: 3}       组合内各品质件数的硬约束
   *   maxSolutions  最多返回解数（默认 5000，超出则 truncated=true）
   *   nodeBudget    DFS 节点预算（默认 3e6），超限返回 exhausted=false
   * 返回 { solutions:[{counts:[{item,count}], total, n, byQuality:{q:sum}}],
   *        truncated, exhausted, nodes, dpPruned }
   * 算法：位集 DP 表 + 沿 DP 引导回溯——只走可行分支，解枚举成本 ∝ 解数×深度；
   *       DP 判定不可行时直接返回（exhausted=true, solutions=[]，dpPruned=true）。
   */
  function enumerateSolutions(opts) {
    const pool = opts.pool, n = opts.n, T = opts.T;
    const allowRepeat = opts.allowRepeat !== false;
    const maxSolutions = opts.maxSolutions || 5000;
    const nodeBudget = opts.nodeBudget || 3e6;
    const mustInclude = new Set(opts.mustInclude || []);
    const mustExclude = new Set(opts.mustExclude || []);
    const qualitySum = opts.qualitySum || null;
    const qualityCount = opts.qualityCount || null;

    // 先扣减必含件（同一 id 按多件传入时请自行在 n/T 扣减）
    let nRem = n, tRem = T;
    const fixed = [];
    for (const id of mustInclude) {
      const it = pool.find(x => x.i === id);
      if (!it) return { solutions: [], truncated: false, exhausted: true, nodes: 0, error: 'mustInclude 不在分组内: ' + id };
      fixed.push(it); nRem--; tRem -= it.p;
      if (nRem < 0 || tRem < 0) return { solutions: [], truncated: false, exhausted: true, nodes: 0 };
    }

    // 按 (价格,品类,品质,宽,高) 分组——同价不同物可能品类/品质不同，
    // 合并会导致交叉过滤（按品类/品质匹配）失真，故全维度分组
    const priceMap = new Map();
    for (const it of pool) {
      if (mustExclude.has(it.i) || mustInclude.has(it.i)) continue;
      const key = it.p + '|' + it.c + '|' + it.q + '|' + it.w + 'x' + it.h;
      if (!priceMap.has(key)) priceMap.set(key, []);
      priceMap.get(key).push(it);
    }
    const groups = Array.from(priceMap.entries())
      .map(([, its]) => ({ p: its[0].p, items: its, mult: allowRepeat ? Infinity : its.length }))
      .sort((a, b) => b.p - a.p);

    if (nRem === 0) {
      if (tRem === 0) {
        return { solutions: [{ counts: fixed.map(it => ({ item: it, count: 1 })), total: T, n, byQuality: qualityTotals(fixed) }], truncated: false, exhausted: true, nodes: 0 };
      }
      return { solutions: [], truncated: false, exhausted: true, nodes: 0, dpPruned: true };
    }
    if (!groups.length) return { solutions: [], truncated: false, exhausted: true, nodes: 0, dpPruned: true };

    const M = groups.length;
    let scale = 0;
    for (const it of pool) scale = gcd(scale, it.p);
    scale = scale || 1;
    const tS = Math.round(tRem / scale);
    if (tS < 0) return { solutions: [], truncated: false, exhausted: true, nodes: 0, dpPruned: true };

    const dp = buildDpTable(groups, nRem, tRem, scale);
    // 可行性：bit tS ∈ dp[0][nRem]
    if (!bitTest(dp, dp[0][nRem], tS)) {
      return { solutions: [], truncated: false, exhausted: true, nodes: 0, dpPruned: true };
    }

    const solutions = [];
    let truncated = false, nodes = 0, exhausted = true;
    const chosen = new Array(M).fill(0);

    function qualityTotals(list) {
      const q = {};
      for (const it of list) q[it.q] = (q[it.q] || 0) + it.p;
      return q;
    }
    function qualityCounts(list) {
      const q = {};
      for (const it of list) q[it.q] = (q[it.q] || 0) + 1;
      return q;
    }

    function record() {
      const counts = [];
      const flat = fixed.slice();
      for (let i = 0; i < M; i++) {
        if (chosen[i] > 0) {
          counts.push({ item: groups[i].items[0], count: chosen[i], price: groups[i].p });
          for (let c = 0; c < chosen[i]; c++) flat.push(groups[i].items[0]);
        }
      }
      if (qualitySum) {
        const qt = qualityTotals(flat);
        for (const q in qualitySum) if ((qt[q] || 0) !== qualitySum[q]) return;
      }
      if (qualityCount) {
        const qc = qualityCounts(flat);
        for (const q in qualityCount) if ((qc[q] || 0) !== qualityCount[q]) return;
      }
      if (solutions.length >= maxSolutions) { truncated = true; exhausted = false; return; }
      solutions.push({ counts, total: T, n, byQuality: qualityTotals(flat) });
    }

    // 引导式 DFS：只进入 dp 判定可行的分支
    function dfs(i, k, s) {
      if (truncated || !exhausted) return;
      if (++nodes > nodeBudget) { exhausted = false; return; }
      if (k === 0) { if (s === 0) record(); return; }
      if (i >= M) return;
      const g = groups[i];
      const pS = Math.round(g.p / scale);
      const cMax = Math.min(k, Math.floor(s / pS), g.mult === Infinity ? k : g.mult);
      for (let c = cMax; c >= 0; c--) {
        const s2 = s - c * pS;
        if (bitTest(dp, dp[i + 1][k - c], s2)) {
          chosen[i] = c;
          dfs(i + 1, k - c, s2);
          if (truncated || !exhausted) { chosen[i] = 0; return; }
        }
      }
      chosen[i] = 0;
    }

    dfs(0, nRem, tS);
    return { solutions, truncated, exhausted, nodes };
  }

  /* ---------------- 主入口：均价反推 ---------------- */

  /**
   * reverseAvg({index, avg, cells, category, quality, outline,
   *              nMax, allowRepeat, mustInclude, mustExclude,
   *              qualitySum, qualityCount, maxSolutions, perN})
   * 返回 { avg, group, feasible:[{n,T,err}], results:[{n,T,solutionCount,
   *         solutions, truncated, exhausted}], best }
   */
  function reverseAvg(opts) {
    const index = opts.index, avg = opts.avg;
    const pool = filterPool(index, opts);
    const nMax = opts.nMax || 60;
    const feasible = feasibleTotals(avg, nMax, opts.rounding);
    const results = [];
    let totalSolutions = 0;
    for (const { n, T, conv } of feasible) {
      const r = enumerateSolutions({
        pool, n, T,
        allowRepeat: opts.allowRepeat,
        mustInclude: opts.mustInclude,
        mustExclude: opts.mustExclude,
        qualitySum: opts.qualitySum,
        qualityCount: opts.qualityCount,
        maxSolutions: opts.maxSolutions || 2000,
        nodeBudget: opts.nodeBudget
      });
      results.push({ n, T, conv, solutionCount: r.solutions.length, truncated: r.truncated, exhausted: r.exhausted, dpPruned: r.dpPruned, solutions: r.solutions });
      totalSolutions += r.solutions.length;
    }
    const withSol = results.filter(r => r.solutionCount > 0);
    return {
      avg, poolSize: pool.length, feasible, results,
      nFeasible: withSol.map(r => r.n),
      totalSolutions,
      best: withSol.length ? withSol.reduce((a, b) => a.solutionCount <= b.solutionCount ? a : b) : null
    };
  }

  /* ---------------- 总价类线索（「所有S级藏品的总价值为X」） ---------------- */

  /**
   * solveTotal({index, total, category, quality, cells, nMin, nMax, ...})
   * 枚举「价格和恰为 total」的组合，件数 n∈[nMin,nMax]。
   */
  function solveTotal(opts) {
    const index = opts.index, total = opts.total;
    const pool = filterPool(index, opts);
    const nMin = opts.nMin || 1, nMax = opts.nMax || 60;
    const results = [];
    for (let n = nMin; n <= nMax; n++) {
      const r = enumerateSolutions({
        pool, n, T: total,
        allowRepeat: opts.allowRepeat,
        mustInclude: opts.mustInclude,
        mustExclude: opts.mustExclude,
        qualitySum: opts.qualitySum,
        qualityCount: opts.qualityCount,
        maxSolutions: opts.maxSolutions || 2000,
        nodeBudget: opts.nodeBudget
      });
      if (r.solutions.length || r.exhausted === false) {
        results.push({ n, solutionCount: r.solutions.length, truncated: r.truncated, exhausted: r.exhausted, solutions: r.solutions });
      }
      if (r.solutions.length >= (opts.maxSolutions || 2000)) break;
    }
    const withSol = results.filter(r => r.solutionCount > 0);
    return { total, poolSize: pool.length, results, totalSolutions: withSol.reduce((s, r) => s + r.solutionCount, 0), best: withSol.length ? withSol.reduce((a, b) => a.solutionCount <= b.solutionCount ? a : b) : null };
  }

  /* ---------------- 组合多个线索（解空间交集） ---------------- */

  /**
   * intersectSolutions(resultA, resultB) → 同时出现在两个反推结果中的组合数。
   * 用于演示「占格均价 + 品质总价值」等线索叠加如何锁定唯一组合。
   * 匹配键：按 (物品id, 件数) 的多重集签名。
   */
  function signature(sol) {
    return sol.counts.map(c => c.item.i + 'x' + c.count).sort().join(',');
  }
  function intersectSolutions(resA, resB) {
    const sigB = new Set();
    for (const r of resB.results) for (const s of r.solutions) sigB.add(signature(s));
    let hit = 0, examples = [];
    for (const r of resA.results) {
      for (const s of r.solutions) {
        if (sigB.has(signature(s))) { hit++; if (examples.length < 5) examples.push(s); }
      }
    }
    return { hits: hit, examples, unique: hit === 1 };
  }

  /* ---------------- 线索文本解析 + 多线索组合求解 ---------------- */

  const CATEGORIES = ['工业物资', '音像文件', '日用服饰', '战术装备', '珠宝饰品', '收藏纪念'];
  const QUALITIES = ['C', 'B', 'A', 'S', 'Z'];

  /**
   * parseClue(text) → 线索规格 | null
   * 支持直播实测措辞（统计数值类）：
   *  「所有占格恰好为2格的藏品，其平均单价价值为144,542.31」→ {type:'avg', group:{cells:2}, avg}
   *  「音像文件类藏品的平均单件价值为362,600」           → {type:'avg', group:{category}, avg}
   *  「所有S级藏品的平均单件价值为?」                    → {type:'avg', group:{quality}, avg}
   *  「所有S级藏品的总价值为3,860,000」                  → {type:'total', group:{quality}, total}
   *  「珠宝饰品类藏品的总价值为241,000」                 → {type:'total', group:{category}, total}
   *  「所有B级藏品的总数量为8件」                        → {type:'count', group:{quality}, count}
   *  「所有S级藏品的总占格数为17格」                     → {type:'cellsCount', group:{quality}, cells:17}
   */
  function parseClue(text) {
    if (typeof text !== 'string') return null;
    let t = text.replace(/\s/g, '');
    // 品类别名（直播/表格变体名 → 目录标准名）
    const ALIAS = { '服饰日用': '日用服饰', '影音品': '音像文件' };
    for (const a in ALIAS) t = t.split(a).join(ALIAS[a]);
    const num = s => parseAvg(s);
    const CAT = CATEGORIES.join('|');
    const NUM = '([\\d,，.]+[kKmM万]?)';
    let m;
    if ((m = t.match(new RegExp('占格恰好为(\\d+)格的藏品[，,]?其平均单价价值为' + NUM)))) {
      return { type: 'avg', group: { cells: +m[1] }, avg: num(m[2]), text };
    }
    if ((m = t.match(new RegExp('(' + CAT + ')类藏品的平均单件价值为' + NUM)))) {
      return { type: 'avg', group: { category: m[1] }, avg: num(m[2]), text };
    }
    if ((m = t.match(new RegExp('所有(C|B|A|S|Z)级藏品的平均单件价值为' + NUM)))) {
      return { type: 'avg', group: { quality: m[1] }, avg: num(m[2]), text };
    }
    if ((m = t.match(new RegExp('所有(C|B|A|S|Z)级藏品的总价值为' + NUM)))) {
      return { type: 'total', group: { quality: m[1] }, total: num(m[2]), text };
    }
    if ((m = t.match(new RegExp('(' + CAT + ')类藏品的总价值为' + NUM)))) {
      return { type: 'total', group: { category: m[1] }, total: num(m[2]), text };
    }
    if ((m = t.match(new RegExp('所有(C|B|A|S|Z)级藏品的总数量为(\\d+)件')))) {
      return { type: 'count', group: { quality: m[1] }, count: +m[2], text };
    }
    if ((m = t.match(new RegExp('(' + CAT + ')类藏品的总数量为(\\d+)件')))) {
      return { type: 'count', group: { category: m[1] }, count: +m[2], text };
    }
    if ((m = t.match(new RegExp('所有(C|B|A|S|Z)级藏品的总占格数为(\\d+)格')))) {
      return { type: 'cellsCount', group: { quality: m[1] }, cells: +m[2], text };
    }
    return null;
  }

  function filterMatches(it, f) {
    if (!f) return true;
    if (f.cells != null && cellsOf(it) !== f.cells) return false;
    if (f.category && it.c !== f.category) return false;
    if (f.quality && it.q !== f.quality) return false;
    return true;
  }

  function filtersOverlap(a, b) {
    for (const k of ['cells', 'category', 'quality']) {
      if (a[k] != null && b[k] != null && a[k] !== b[k]) return false;
    }
    return true;
  }

  function solMatchStats(sol, filter) {
    let sum = 0, n = 0;
    for (const c of sol.counts) {
      if (filterMatches(c.item, filter)) { sum += (c.price || c.item.p) * c.count; n += c.count; }
    }
    return { sum, n };
  }

  function flatSolutions(res) {
    const out = [];
    for (const r of res.results) for (const s of r.solutions) out.push(s);
    return out;
  }

  /**
   * solveCombined({index, clues|texts, allowRepeat, maxSolutions, nMax})
   * 多条统计线索联合反推：
   *   1. 每条 avg/total 线索独立枚举各自分组的 (n,T) 组合解；
   *   2. 两两分组若重叠（如「2格均价」∩「S总价值」），交叉一致性检验：
   *      A∩B 的价格和与件数从两侧计算必须相等，否则剔除；
   *   3. count/cellsCount 线索作为硬上界参与检验。
   * 返回 { groups:[{clue, filter, results, survivors}], pairs:[{a,b,keptA,keptB,example}],
   *        uniquePair, notes }
   */
  function solveCombined(opts) {
    const index = opts.index;
    const clues = opts.clues || (opts.texts || []).map(parseClue).filter(Boolean);
    const maxSolutions = opts.maxSolutions || 2000;
    const allowRepeat = opts.allowRepeat !== false;
    const nMax = opts.nMax || 60;
    const groups = [];
    for (const clue of clues) {
      if (clue.type === 'avg') {
        const res = reverseAvg(Object.assign({ index, allowRepeat, maxSolutions, nMax }, clue.group, { avg: clue.avg }));
        groups.push({ clue, filter: clue.group, res, survivors: null });
      } else if (clue.type === 'total') {
        const res = solveTotal(Object.assign({ index, allowRepeat, maxSolutions, nMin: 1, nMax }, clue.group, { total: clue.total }));
        groups.push({ clue, filter: clue.group, res, survivors: null });
      } else {
        groups.push({ clue, filter: clue.group, res: null, survivors: null });
      }
    }
    // 阶段1：count / cellsCount 线索作为硬上界，先过滤各枚举组的存活解
    for (const g of groups) {
      if (g.res) g.solutions = flatSolutions(g.res);
    }
    for (const g of groups) {
      if (g.res || !g.solutions) continue;
      if (g.clue.type === 'count') {
        for (const other of groups) {
          if (other === g || !other.solutions) continue;
          if (!filtersOverlap(other.filter, g.filter)) continue;
          other.solutions = other.solutions.filter(sol => solMatchStats(sol, g.filter).n <= g.clue.count);
        }
      } else if (g.clue.type === 'cellsCount') {
        for (const other of groups) {
          if (other === g || !other.solutions) continue;
          if (!filtersOverlap(other.filter, g.filter)) continue;
          // 占格上界：其他组的该分组件所占格数 ≤ cellsCount（近似：按件数×格数）
          other.solutions = other.solutions.filter(sol => {
            let c = 0;
            for (const cc of sol.counts) if (filterMatches(cc.item, g.filter)) c += cc.count * cellsOf(cc.item);
            return c <= g.clue.cells;
          });
        }
      }
    }
    // 阶段2：avg/total 组两两交叉一致性（A∩B 的价格和与件数从两侧计算必须相等）
    const pairs = [];
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const A = groups[i], B = groups[j];
        if (!A.res || !B.res) continue;
        if (!filtersOverlap(A.filter, B.filter)) continue;
        const listA = A.solutions.slice(0, maxSolutions);
        const listB = B.solutions.slice(0, maxSolutions);
        const sigB = new Map();
        for (const solB of listB) {
          const st = solMatchStats(solB, A.filter);
          const key = st.sum + ':' + st.n;
          if (!sigB.has(key)) sigB.set(key, []);
          sigB.get(key).push(solB);
        }
        const keptListA = [];
        const keptSetB = new Set();
        let example = null;
        for (const solA of listA) {
          const st = solMatchStats(solA, B.filter);
          const cands = sigB.get(st.sum + ':' + st.n);
          if (cands && cands.length) {
            keptListA.push(solA);
            for (const c of cands) keptSetB.add(c);
            if (!example) example = { a: solA, b: cands[0], overlap: st };
          }
        }
        A.solutions = keptListA;
        B.solutions = Array.from(keptSetB);
        pairs.push({ a: A.clue.text, b: B.clue.text, keptA: keptListA.length, keptB: keptSetB.size, example });
      }
    }
    for (const g of groups) if (g.res) g.survivors = g.solutions;
    const uniquePair = pairs.some(p => p.keptA === 1 && p.keptB === 1);
    return { groups, pairs, uniquePair,
      notes: ['同价同品类同品质同尺寸的物品在组合中可互换；交叉检验按 (品类,品质,占格) 归属计算 A∩B'] };
  }

  return {
    parseAvg, parseTotal, cellsOf, buildIndex, filterPool,
    identifyCandidateGroup, feasibleTotals, enumerateSolutions,
    reverseAvg, solveTotal, intersectSolutions, signature,
    parseClue, solveCombined, filterMatches, filtersOverlap
  };
});
