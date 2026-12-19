/*!
 * valuation.js — 拍卖大亨整箱估值 + 蒙特卡洛 + 出价建议（纯 JS，无依赖，浏览器/Node 通用）
 * ---------------------------------------------------------------------------
 * 模型（v2，依据 research/refs.md 社区实证 + 直播结算校准）：
 *
 * 1) 品质先验（按件）：
 *    富豪场（kinggod 12/5 补丁后 20局705件）：C13.0% B12.8% A37.3% S32.6% Z4.3%
 *    新贵/大众（ZZZGG 84局口径）：新贵 C25.2 B28.1 A31.0 S14.8 Z0.8；大众 C53.2 B32.6 A13.0 S1.1 Z0.2
 * 2) 同品质内单品权重：f(i) = 1/(cells^0.35 × (max(1000,p)/100000)^α)
 *    α：富豪 0.14（补丁后反价值衰减几乎无效）/ 新贵·大众 0.65
 * 3) 盒结构（直播 10 局结算实证：存在空盒/单件盒/常规 18~26 件盒）：
 *    P(退化盒) ≈ 0.40（富豪，4/10 直播样本为 N≤4 的小盒）
 *    退化盒：N ~ U{0..4}，N=0 时盒值=300（空盒基准价）
 *    常规盒：目标占格 C ~ Triangular(96,110,120)，按权重抽件至占格≥C
 * 4) 场次校准（ZZZGG 84 局）：整箱价值 ≈ 已识别件基准价之和 × K（K≈1.07~1.13）；
 *    未识别部分乘 mode factor：大众 0.883 / 新贵 1.427 / 富豪 1.222
 * 5) 出价规则（三选一对比）：
 *    H1 推荐投档 = 0.88 × P50；H2 止损 = 0.92 × P25
 *    H3 Terry 非对称惩罚：E[V] − B − 0.25·E[max(0,B−V)] = 0 的解 B*
 *       （不中标者分 25% 溢价 ⇒ 亏时相对收手亏 1.25 倍）
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VALUATION = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------------- 参数 ---------------- */

  const PRIORS = {
    rich:    { C: 0.130, B: 0.128, A: 0.373, S: 0.326, Z: 0.043 }, // kinggod 补丁后 705 件
    newrich: { C: 0.252, B: 0.281, A: 0.310, S: 0.148, Z: 0.008 }, // ZZZGG 84 局
    common:  { C: 0.532, B: 0.326, A: 0.130, S: 0.011, Z: 0.002 }  // ZZZGG 84 局
  };
  const ALPHA = { rich: 0.14, newrich: 0.65, common: 0.65 };
  const MODE_FACTOR = { common: 0.883, newrich: 1.427, rich: 1.222 };
  const K_RANGE = [1.07, 1.13];
  const BOX = {
    pDegenerate: { rich: 0.06, newrich: 0.04, common: 0.03 }, // 直播 42 局：仅 2 局单件盒（4.8%）
    smallNWeights: [0.10, 0.40, 0.20, 0.15, 0.15],            // N=0..4 的权重（单件盒为主）
    regularN: [18, 26],      // 常规盒件数范围（参考）
    cells: [84, 96, 110]     // Triangular(min, mode, max)：目标占格
  };
  /* 价值盘（v2.3）：直播 21 局常规盒呈三峰（低 3.7~5M / 中 5~8M / 高 8.5~11.7M），
     对应社区「价值盘」机制（低<5M/中5-8M/高>8M，12/5 补丁提高高价值盘概率）。
     各盘用不同品质先验；边际 S≈28%（略低于 kinggod 32.6%，以直播价值分布为准） */
  const PLATES = {
    weights: { low: 0.66, mid: 0.12, high: 0.22 },
    low:  { C: 0.18, B: 0.22, A: 0.42, S: 0.17, Z: 0.01 },
    mid:  { C: 0.15, B: 0.19, A: 0.40, S: 0.24, Z: 0.02 },
    high: { C: 0.045, B: 0.065, A: 0.295, S: 0.51, Z: 0.085 }
  };
  const EMPTY_BOX_VALUE = 300;
  /* 溢价分成比例：游戏内引导 5/5 原文（用户 30 张截图逐张核对）——
     「当成交价高于盲盒价值时，另外3名竞拍者将各获得超出部分的25%，获拍者不获得返还」。
     即净返还_i = 0.25×超额 − 该玩家本局成本（线索+抢拍），获拍者无返还。
     （此前一度改 1/3 系 Seele 泄露文本「均分」误转录；最早 19 样本拟合的 25% 才是对的。
       1/3 保留为历史选项，可传 divShare 覆盖） */
  const DIV_SHARE = 0.25;

  /* ---------------- 工具 ---------------- */

  /** mulberry32 可复现 PRNG */
  function makeRng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function triangular(rng, min, mode, max) {
    const u = rng();
    const f = (mode - min) / (max - min);
    if (u < f) return min + Math.sqrt(u * (max - min) * (mode - min));
    return max - Math.sqrt((1 - u) * (max - min) * (max - mode));
  }

  const cellsOf = (it) => (it.w | 0) * (it.h | 0);

  function quantile(sorted, p) {
    if (!sorted.length) return NaN;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  /** 加权分位数（samples 与 weights 等长） */
  function weightedQuantile(samples, weights, p) {
    const pairs = samples.map((v, i) => [v, weights[i]]).sort((a, b) => a[0] - b[0]);
    const total = pairs.reduce((s, x) => s + x[1], 0);
    let acc = 0;
    for (const [v, w] of pairs) {
      acc += w;
      if (acc / total >= p) return v;
    }
    return pairs[pairs.length - 1][0];
  }

  /* ---------------- 采样器 ---------------- */

  /**
   * buildSampler(items, venue) → { sample(rng), pool }
   * items: catalog 数组；venue: 'rich'|'newrich'|'common'
   * 权重 w(i) = P(q_i) × f(i) / Σ_{j∈q_i} f(j)，f(i)=1/(cells^0.35·(v/1e5)^α)
   */
  function buildSampler(items, venue) {
    return buildSamplerPrior(items, PRIORS[venue] || PRIORS.rich, ALPHA[venue] != null ? ALPHA[venue] : 0.65);
  }

  /** 价值盘混合采样器：按盘权重选盘再抽件（VOI 世界采样用，与校准模型一致） */
  function buildMixtureSampler(items, venue) {
    const alpha = ALPHA[venue] != null ? ALPHA[venue] : 0.65;
    const samplers = {
      low: buildSamplerPrior(items, PLATES.low, alpha),
      mid: buildSamplerPrior(items, PLATES.mid, alpha),
      high: buildSamplerPrior(items, PLATES.high, alpha)
    };
    const w = PLATES.weights;
    function sample(rng) {
      const u = rng();
      if (u < w.low) return samplers.low.sample(rng);
      if (u < w.low + w.mid) return samplers.mid.sample(rng);
      return samplers.high.sample(rng);
    }
    return { sample };
  }

  /** 按显式品质先验构造采样器（价值盘用） */  function buildSamplerPrior(items, prior, alpha) {
    // 每品质归一化因子
    const norm = {};
    for (const q of ['C', 'B', 'A', 'S', 'Z']) {
      let s = 0;
      for (const it of items) {
        if (it.q !== q) continue;
        s += 1 / (Math.pow(cellsOf(it), 0.35) * Math.pow(Math.max(1000, it.p) / 100000, alpha));
      }
      norm[q] = s;
    }
    const cdf = [];
    let acc = 0;
    for (const it of items) {
      const f = 1 / (Math.pow(cellsOf(it), 0.35) * Math.pow(Math.max(1000, it.p) / 100000, alpha));
      const w = (prior[it.q] || 0) * f / (norm[it.q] || 1);
      acc += w;
      cdf.push({ it, cdf: acc });
    }
    const total = acc;
    function sample(rng) {
      const u = rng() * total;
      let lo = 0, hi = cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid].cdf < u) lo = mid + 1; else hi = mid;
      }
      return cdf[lo].it;
    }
    return { sample, pool: items, totalWeight: total };
  }

  /* ---------------- 单次整箱模拟 ---------------- */

  /**
   * simulateBox({sampler, venue, rng, constraints}) → {items, value, cells, n}
   * constraints（可选，全部为盒内真实统计线索）:
   *   qualityValue: {S: 3860000}   品质总价值（精确替换）
   *   qualityCount: {Z: 2}         品质件数（强制该品质件数）
   *   categoryValue: {音像文件: 725200} 品类总价值（精确替换）
   *   avgValue: {cells2: 144542.31, 音像文件: 362600} 均价线索（重要性权重）
   *   refMin / refMax: 参考估值（下限硬截断）
   */
  function simulateBox(opts) {
    const sampler = opts.sampler, venue = opts.venue, rng = opts.rng;
    const C = opts.constraints || {};
    let pDeg = BOX.pDegenerate[venue] != null ? BOX.pDegenerate[venue] : 0.4;
    // v2.1：盘面已揭示 ≥5 件 ⇒ 盒内 ≥5 件 ⇒ 退化盒（N≤4）不可能；约束件数和 >4 同理
    const forceRegular = opts.forceRegular ||
      (opts.revealedCount != null && opts.revealedCount >= 5) ||
      (C.qualityCount && Object.values(C.qualityCount).reduce((a, b) => a + b, 0) > 4);
    if (forceRegular) pDeg = 0;
    let items = [];
    let cells = 0;
    let boxPlate = null;

    if (rng() < pDeg) {
      // 退化盒：N ~ 加权{0..4}（已揭示 R 件 ⇒ N ≥ R）
      const minN = opts.revealedCount || 0;
      const u = rng();
      let n = 0, acc = 0;
      const w = BOX.smallNWeights;
      const wSum = w.slice(minN).reduce((a, b) => a + b, 0) || 1;
      for (let i = minN; i < w.length; i++) {
        acc += w[i] / wSum;
        if (u < acc) { n = i; break; }
      }
      for (let i = 0; i < n; i++) { const it = sampler.sample(rng); items.push(it); cells += cellsOf(it); }
    } else {
      // 常规盒：先抽价值盘（低/中/高），再按盘先验抽件至占格达标（已揭示件占格从目标扣除）
      const pre = opts.preCells || 0;
      const target = Math.max(0, Math.round(triangular(rng, BOX.cells[0], BOX.cells[1], BOX.cells[2])) - pre);
      let samplerHere = sampler, plate = 'base';
      if (opts.plateSamplers) {
        const u2 = rng();
        const w = PLATES.weights;
        if (u2 < w.low) { plate = 'low'; samplerHere = opts.plateSamplers.low; }
        else if (u2 < w.low + w.mid) { plate = 'mid'; samplerHere = opts.plateSamplers.mid; }
        else { plate = 'high'; samplerHere = opts.plateSamplers.high; }
      }
      let guard = 0;
      while (cells < target && guard++ < 200) {
        const it = samplerHere.sample(rng);
        items.push(it); cells += cellsOf(it);
      }
      boxPlate = plate;
    }

    // 品质/品类件数与总价值约束：精确替换
    if (C.categoryCount) {
      for (const c in C.categoryCount) {
        const want = C.categoryCount[c];
        const have = items.filter(it => it.c === c).length;
        if (have > want) {
          let rm = have - want;
          items = items.filter(it => {
            if (it.c === c && rm > 0) { rm--; cells -= cellsOf(it); return false; }
            return true;
          });
        } else if (have < want) {
          const pool = sampler.pool.filter(it => it.c === c);
          for (let i = have; i < want; i++) {
            const it = pool[Math.floor(rng() * pool.length)];
            items.push(it); cells += cellsOf(it);
          }
        }
      }
    }
    if (C.qualityCount) {
      for (const q in C.qualityCount) {
        const want = C.qualityCount[q];
        const have = items.filter(it => it.q === q).length;
        if (have > want) {
          let rm = have - want;
          items = items.filter(it => {
            if (it.q === q && rm > 0) { rm--; cells -= cellsOf(it); return false; }
            return true;
          });
        } else if (have < want) {
          const pool = sampler.pool.filter(it => it.q === q);
          for (let i = have; i < want; i++) {
            const it = pool[Math.floor(rng() * pool.length)];
            items.push(it); cells += cellsOf(it);
          }
        }
      }
    }
    let value = items.reduce((s, it) => s + it.p, 0);
    if (C.qualityValue) {
      // 分组求和替换：value := value − 该品质采样和 + 线索值
      for (const q in C.qualityValue) {
        const cur = items.filter(it => it.q === q).reduce((s, it) => s + it.p, 0);
        value += C.qualityValue[q] - cur;
      }
    }
    if (C.categoryValue) {
      for (const c in C.categoryValue) {
        const cur = items.filter(it => it.c === c).reduce((s, it) => s + it.p, 0);
        value += C.categoryValue[c] - cur;
      }
    }
    if (C.refMin != null && value < C.refMin) value = C.refMin;
    if (C.refMax != null && value > C.refMax) value = C.refMax;
    // 价值盘后验用：约束组的采样和（替换前），按盘记录
    const groupSums = {};
    if (C.qualityValue) for (const q in C.qualityValue) groupSums['q:' + q] = items.filter(it => it.q === q).reduce((s, it) => s + it.p, 0);
    if (C.categoryValue) for (const c in C.categoryValue) groupSums['c:' + c] = items.filter(it => it.c === c).reduce((s, it) => s + it.p, 0);
    return { items, value: Math.max(0, Math.round(value)), cells, n: items.length, plate: boxPlate, groupSums };
  }

  /** 均价/总额线索的重要性权重（对数高斯）——VOI 用：按答案似然重加权，保留盘型信息 */
  function avgClueWeight(box, avgClues) {
    if (!avgClues) return 1;
    let logw = 0;
    for (const clue of avgClues) {
      // clue: {cells|category|quality|perCell, avg|total}
      const members = box.items.filter(it =>
        clue.cells != null ? cellsOf(it) === clue.cells :
        clue.category != null ? it.c === clue.category :
        clue.quality != null ? it.q === clue.quality : true);
      let mu, sigma;
      if (clue.total != null) {
        // 总价值线索：组内价值和
        if (!members.length) { logw -= 3; continue; }
        mu = members.reduce((s, it) => s + it.p, 0);
        sigma = clue.sigma || Math.max(5000, 0.15 * clue.total);
      } else if (clue.perCell != null) {
        // 每格均价线索：整盒价值/总格
        const tc = box.items.reduce((s, it) => s + cellsOf(it), 0);
        if (!tc) { logw -= 3; continue; }
        mu = box.value / tc;
        sigma = clue.sigma || Math.max(500, 0.15 * clue.perCell);
      } else {
        // 均价线索：组内平均单价
        if (!members.length) { logw -= 3; continue; }
        mu = members.reduce((s, it) => s + it.p, 0) / members.length;
        sigma = clue.sigma || Math.max(5000, 0.25 * clue.avg);
      }
      const target = clue.total != null ? clue.total : clue.perCell != null ? clue.perCell : clue.avg;
      logw -= 0.5 * Math.pow((mu - target) / sigma, 2);
    }
    return Math.exp(logw);
  }

  /* ---------------- 主入口：蒙特卡洛估值 ---------------- */

  /**
   * simulate({items, venue, sims, seed, revealed, constraints, avgClues})
   *   items      catalog 数组（355 件）
   *   revealed   已完整揭示的物品 id 数组（价值直接计入，并从采样池剔除）
   *   constraints/avgClues 见 simulateBox
   * 返回 { quantiles:{P10,P25,P30,P50,P75,P90}, mean, median, samples,
   *         bids:{h1_0.88P50, h2_0.92P25, terry}, degenerateRate }
   */
  function simulate(opts) {
    const items = opts.items, venue = opts.venue || 'rich';
    const sims = opts.sims || 4000;
    const rng = makeRng(opts.seed || 42);
    const revealed = new Set(opts.revealed || []);
    const pool = revealed.size ? items.filter(it => !revealed.has(it.i)) : items;
    const sampler = buildSampler(pool, venue);
    // 价值盘采样器（v2.3）：低/中/高三档品质先验
    const alpha = ALPHA[venue] != null ? ALPHA[venue] : 0.65;
    const plateSamplers = {
      low: buildSamplerPrior(pool, PLATES.low, alpha),
      mid: buildSamplerPrior(pool, PLATES.mid, alpha),
      high: buildSamplerPrior(pool, PLATES.high, alpha)
    };
    const revealedValue = opts.revealedValue != null ? opts.revealedValue :
      items.filter(it => revealed.has(it.i)).reduce((s, it) => s + it.p, 0);

    const values = [];
    const weights = [];
    let degenerateCount = 0;
    const plateStats = {};
    const revealedCells = opts.revealedCells != null ? opts.revealedCells :
      items.filter(it => revealed.has(it.i)).reduce((s, it) => s + cellsOf(it), 0);
    for (let s = 0; s < sims; s++) {
      const box = simulateBox({
        sampler, venue, rng, constraints: opts.constraints,
        preCells: revealedCells,
        revealedCount: opts.revealedCount != null ? opts.revealedCount : (revealed.size || 0),
        forceRegular: opts.forceRegular,
        plateSamplers
      });
      if (box.n <= 4) degenerateCount++;
      let v = box.value + revealedValue;
      values.push(v);
      const w = avgClueWeight(box, opts.avgClues);
      weights.push(w);
      // 价值盘统计（后验接口用）
      if (box.plate) {
        if (!plateStats[box.plate]) plateStats[box.plate] = { n: 0, wSum: 0, groupSums: {} };
        const ps = plateStats[box.plate];
        ps.n++; ps.wSum += w;
        for (const k in box.groupSums) {
          (ps.groupSums[k] = ps.groupSums[k] || []).push(box.groupSums[k]);
        }
      }
    }
    // ★ 均价/总额线索（软权重）→ 按权重重采样，使 samples/quantiles/terry/bids 全部反映后验
    //   （此前权重只进 weightedQuantiles，主路径用未加权样本——信息被丢弃）
    let effValues = values;
    if (opts.avgClues && weights.some(w => w < 0.999)) {
      const tot = weights.reduce((a, b) => a + b, 0);
      if (tot > 0) {
        const cum = []; let acc = 0;
        for (const w of weights) { acc += w; cum.push(acc); }
        effValues = new Array(values.length);
        for (let i = 0; i < values.length; i++) {
          const u = rng() * tot;
          let lo = 0, hi = cum.length - 1;
          while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < u) lo = m + 1; else hi = m; }
          effValues[i] = values[lo];
        }
      }
    }
    const sorted = effValues.slice().sort((a, b) => a - b);
    const q = p => quantile(sorted, p);
    const qw = p => weightedQuantile(values, weights, p);
    const mean = effValues.reduce((a, b) => a + b, 0) / effValues.length;
    const p50 = q(0.5), p25 = q(0.25);
    return {
      quantiles: { P10: q(0.1), P25: p25, P30: q(0.3), P50: p50, P75: q(0.75), P90: q(0.9) },
      weightedQuantiles: { P10: qw(0.1), P25: qw(0.25), P50: qw(0.5), P90: qw(0.9) },
      mean, median: p50,
      samples: effValues,
      weights,
      degenerateRate: degenerateCount / sims,
      platePosterior: platePosterior(plateStats, opts, sims),
      plateRaw: Object.fromEntries(Object.keys(plateStats).map(k => [k, plateStats[k].n])),
      bids: {
        h1_recommended: Math.round(0.88 * p50 / 50000) * 50000,   // 0.88×P50（5万取整）
        h2_stoploss: Math.round(0.92 * p25 / 50000) * 50000,      // 0.92×P25（5万取整）
        terry: terryThreshold(effValues)
      }
    };
  }

  /**
   * platePosterior(plateStats, opts, sims) → {low, mid, high}
   * 价值盘后验（ui-design 三段概率条数据）：
   *   P(盘 | 线索) ∝ p(盘) × Π_clues L(线索值 | 盘)
   *   - avgClue 线索：已按样本重要性权重计入 wSum（加权频率即后验近似）
   *   - qualityValue/categoryValue 线索：对该盘采样组 sums 的均值 μ、σ 做
   *     高斯似然 exp(-0.5((X-μ)/max(σ, 0.08X))²)
   * 无线索时退化为先验权重（0.55/0.15/0.30）。
   */
  function platePosterior(plateStats, opts, sims) {
    const C = opts.constraints || {};
    const keys = new Set();
    if (C.qualityValue) for (const q in C.qualityValue) keys.add('q:' + q);
    if (C.categoryValue) for (const c in C.categoryValue) keys.add('c:' + c);
    const plates = ['low', 'mid', 'high'];
    const logP = {};
    let Z = 0;
    for (const p of plates) {
      const ps = plateStats[p];
      if (!ps || !ps.n) { logP[p] = -Infinity; continue; }
      // 先验：avgClue 加权频率（无 avgClue 时即采样频率=先验权重）
      let log = Math.log(ps.wSum / sims);
      for (const k of keys) {
        const arr = ps.groupSums[k];
        if (!arr || arr.length < 20) continue;
        const mu = arr.reduce((a, b) => a + b, 0) / arr.length;
        const sd = Math.sqrt(arr.reduce((s, v) => s + (v - mu) ** 2, 0) / arr.length);
        const X = k[0] === 'q' ? C.qualityValue[k.slice(2)] : C.categoryValue[k.slice(2)];
        const sigma = Math.max(sd, 0.08 * X);
        log += -0.5 * ((X - mu) / sigma) ** 2;
      }
      logP[p] = log;
      Z += Math.exp(log);
    }
    const out = {};
    for (const p of plates) out[p] = Z > 0 ? Math.exp(logP[p]) / Z : (PLATES.weights[p] || 0);
    return out;
  }

  /**
   * terryThreshold(values, divShare) → B*
   * 解 E[V] − B − divShare·E[max(0,B−V)] = 0（f(B) 单调递减，二分求根）。
   * 含义：出价 B* 时边际期望收益=0；高于 B* 必亏（相对收手亏 1.25 倍）。
   * divShare：溢价分成比例（游戏内原文各 25%——用户截图定案；1/3 保留为历史选项，默认 0.25）
   */
  function terryThreshold(values, divShare) {
    const share = divShare == null ? DIV_SHARE : divShare;
    const n = values.length;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    let lo = Math.min(...values), hi = Math.max(...values);
    const f = B => {
      let pen = 0;
      for (const v of values) if (B > v) pen += B - v;
      return mean - B - share * pen / n;
    };
    if (f(lo) < 0) return lo; // 即使最低价也亏 → 不出价
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /* ---------------- 已识别件估值（K 系数路径，ZZZGG 口径） ---------------- */

  /**
   * estimateByKnownSum(knownSum, venue) → {low, mid, high}
   * 整箱 ≈ 已识别件基准价之和 × K（1.07~1.13，r=0.92~0.98）
   */
  function estimateByKnownSum(knownSum, venue) {
    const mf = MODE_FACTOR[venue] || 1;
    return {
      low: Math.round(knownSum * K_RANGE[0]),
      mid: Math.round(knownSum * ((K_RANGE[0] + K_RANGE[1]) / 2)),
      high: Math.round(knownSum * K_RANGE[1]),
      modeFactor: mf
    };
  }

  /* ---------------- v2.4：对手出价模型 ---------------- */

  /**
   * winningBidsFromSettlements(settlements, invEst) → [{v, w, winner, id}]
   * 从结算五元组反推每局成交价 W：profit = V − spend，W = spend − inv，
   * inv（获拍者投入）用 invEst 估计（默认 150k，25% 校验样本中位）。
   */
  function winningBidsFromSettlements(settlements, invEst) {
    invEst = invEst == null ? 150000 : invEst;
    const out = [];
    for (const x of settlements) {
      if (x.box_value == null || x.winner_spend == null) continue;
      if (x.box_value === 300) continue; // 动画起点，跳过
      out.push({ v: x.box_value, w: Math.max(600000, x.winner_spend - invEst), winner: x.winner, id: x.id });
    }
    return out;
  }

  /**
   * bidCurve({values, opponentBids, investment, bMin, bMax, step, plate}) →
   *   { curve:[{b, winRate, evWin, evLose, ev}], optimal, evNoBid }
   * 对手出价模型（v2.4/v2.5）：对手最高出价 = 历史成交价经验分布。
   *   opponentBids: 数组（合并分布）或 {low,mid,high} 分层对象 + plate（按盘型分层——
   *   43 局实证：低盘对手成交价均值 6.3M / 高盘 8.7M，分层后知情出价才有意义）
   *   得拍：利润 = V − B − investment
   *   未得拍：分红 = 0.25×max(0, W_win − V) − investment（亏损上限=投入）
   * optimal = 期望利润最大的出价（含「不出价只吃分红」基线 evNoBid）。
   */
  function bidCurve(opts) {
    const investment = opts.investment == null ? 150000 : opts.investment;
    let oppBids = opts.opponentBids;
    if (oppBids && !Array.isArray(oppBids)) {
      // 分层对象：按 plate 取层（未知盘型则合并全层）
      const layers = opts.plate ? (oppBids[opts.plate] || []) :
        [].concat(oppBids.low || [], oppBids.mid || [], oppBids.high || []);
      oppBids = layers;
    }
    const values = opts.values, opp = oppBids;
    const bMin = opts.bMin || 600000, bMax = opts.bMax || 12000000, step = opts.step || 50000;
    const share = opts.divShare == null ? DIV_SHARE : opts.divShare;
    const meanV = values.reduce((a, b) => a + b, 0) / values.length;
    const meanDiv = opp.reduce((s, w) => {
      let d = 0;
      for (const v of values) d += Math.max(0, w - v);
      return s + share * d / values.length;
    }, 0) / opp.length;
    const evNoBid = meanDiv - investment;
    const curve = [];
    let optimal = null;
    for (let b = bMin; b <= bMax; b += step) {
      let win = 0;
      for (const w of opp) if (b > w) win++;
      const winRate = win / opp.length;
      const evWin = meanV - b - investment;
      const evLose = meanDiv - investment;
      const ev = winRate * evWin + (1 - winRate) * evLose;
      curve.push({ b, winRate, evWin, evLose, ev });
      if (!optimal || ev > optimal.ev) optimal = { b, winRate, evWin, evLose, ev };
    }
    if (evNoBid > optimal.ev) optimal = { b: 0, winRate: 0, evWin: null, evLose: evNoBid, ev: evNoBid, noBid: true };
    return { curve, optimal, evNoBid, meanDiv };
  }

  return {
    PRIORS, ALPHA, MODE_FACTOR, K_RANGE, BOX, PLATES, EMPTY_BOX_VALUE, DIV_SHARE, cellsOf,
    makeRng, triangular, quantile, weightedQuantile,
    buildSampler, buildSamplerPrior, buildMixtureSampler, simulateBox, avgClueWeight, simulate, terryThreshold, estimateByKnownSum,
    winningBidsFromSettlements, bidCurve
  };
});
