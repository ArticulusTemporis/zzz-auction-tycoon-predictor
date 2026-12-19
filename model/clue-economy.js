/* clue-economy.js — 线索经济学：VOI（信息价值）模型 v2（依赖 valuation.js + clue-catalog.js）
 *
 * 原理：一条线索的价值 = 带它决策的 EV − 不带它的 EV。
 *   竞拍时答案未知（卡面是「?」），对「可能的答案分布」取期望：
 *     maxBid = E_world[ EV(知道该局答案后的最优出价) ] − EV(当前信息下最优出价)
 *
 * v2 统一架构（修复 v1 的分布不一致）：
 *   · 世界盒、条件模拟、无信息基线全部用「价值盘混合采样器」（与校准模型一致）
 *   · 条件分布 = 按答案似然重加权盘型（统计类：组统计高斯；揭示类：品质/占格/品类件数构成）
 *   · 统计类答案在条件盘内做精确替换（盘型已按答案选好，替换是小修正）
 *   · opponentsKnow=true：对手也知道 → 对手出价=条件价值分布（竞争极限，量化遮蔽价值）
 */
(function (global) {
  'use strict';

  let V, CC;
  // 各盘型品类占比（gen-fit-data.js 模拟 6000 盒/盘的 categoryShare，用于件数似然）
  const PLATE_CAT_SHARE = {
    low:  { 战术装备: 0.187, 工业物资: 0.306, 收藏纪念: 0.069, 日用服饰: 0.197, 珠宝饰品: 0.169, 音像文件: 0.073 },
    mid:  { 战术装备: 0.196, 工业物资: 0.285, 收藏纪念: 0.089, 日用服饰: 0.188, 珠宝饰品: 0.163, 音像文件: 0.079 },
    high: { 战术装备: 0.236, 工业物资: 0.191, 收藏纪念: 0.173, 日用服饰: 0.156, 珠宝饰品: 0.136, 音像文件: 0.107 }
  };
  let PLATE_CPI = null; // 各盘型单件均格（懒计算）
  function plateCPI(items) {
    if (PLATE_CPI) return PLATE_CPI;
    const out = {};
    for (const p of ['low', 'mid', 'high']) {
      let sum = 0, wsum = 0;
      for (const it of items) { const w = V.PLATES[p][it.q] || 0; sum += w * V.cellsOf(it); wsum += w; }
      out[p] = wsum ? sum / wsum : 2.7;
    }
    PLATE_CPI = out;
    return out;
  }
  function init() {
    if (V) return;
    V = (typeof module !== 'undefined' && module.exports) ? require('./valuation.js') : global.VALUATION;
    CC = (typeof module !== 'undefined' && module.exports) ? require('./clue-catalog.js') : global.CLUE_CATALOG;
  }

  // 从盒（{items, value}）里算出线索答案（按目录 id）
  function answerOf(box, id, text) {
    const items = box.items || [];
    const q = (String(text).match(/所有(.)级/) || [])[1];
    const cat = (String(text).match(/(.+?)类藏品的/) || [])[1];
    const cat2 = (String(text).match(/(.+?)类藏品的/) || [])[1];
    const cellsN = +(String(text).match(/恰好为(\d+)格/) || [])[1];
    switch (id) {
      case 'stat-quality-value': return items.filter(it => it.q === q).reduce((s, it) => s + it.p, 0);
      case 'stat-quality-count': return items.filter(it => it.q === q).length;
      case 'stat-quality-cells': return items.filter(it => it.q === q).reduce((s, it) => s + V.cellsOf(it), 0);
      case 'stat-quality-avg': {
        const sub = items.filter(it => it.q === q);
        return sub.length ? sub.reduce((s, it) => s + it.p, 0) / sub.length : 0;
      }
      case 'stat-cells-avg': case 'stat-cells-avg-q': {
        const sub = items.filter(it => V.cellsOf(it) === cellsN);
        return sub.length ? sub.reduce((s, it) => s + it.p, 0) / sub.length : 0;
      }
      case 'stat-category-count': return items.filter(it => it.c === cat2).length;
      case 'stat-category-value': return items.filter(it => it.c === cat).reduce((s, it) => s + it.p, 0);
      case 'stat-category-avg': {
        const sub = items.filter(it => it.c === cat);
        return sub.length ? sub.reduce((s, it) => s + it.p, 0) / sub.length : 0;
      }
      case 'stat-cells-avg-all': {
        const tc = items.reduce((s, it) => s + V.cellsOf(it), 0);
        return tc ? box.value / tc : 0;
      }
      case 'dir-full-category-all': case 'dir-fullinfo-category-all':
        return { revealed: items.filter(it => it.c === cat) };
      case 'rand-fullinfo': case 'rand-triple': case 'rand-quality': case 'rand-quality-category':
      case 'rand-quality-outline': case 'rand-outline-category': case 'rand-outline': case 'rand-category': {
        const n = +(String(text).match(/(\d+)件/) || [0, 3])[1];
        return { revealed: items.slice(0, Math.min(n, items.length)) };
      }
      case 'query-maxquality-value': case 'query-maxquality-cells': case 'dir-extreme-value': case 'dir-extreme-cells':
        return { revealed: items.slice().sort((x, y) => y.p - x.p).slice(0, 1) };
      case 'steal': return null;
      default: return null;
    }
  }

  // 答案的盘型似然：P(answer | plate) —— 高斯（统计类）或构成似然（揭示类）
  const STAT_CACHE = {};
  function plateAnswerStats(items, venue, clue, text) {
    const key = venue + '|' + clue.id + '|' + text;
    if (STAT_CACHE[key]) return STAT_CACHE[key];
    const alpha = V.ALPHA[venue] != null ? V.ALPHA[venue] : 0.65;
    const out = {};
    for (const p of ['low', 'mid', 'high']) {
      const sm = V.buildSamplerPrior(items, V.PLATES[p], alpha);
      const rng = V.makeRng(4242 + p.length);
      const vals = [];
      for (let i = 0; i < 400; i++) {
        const target = Math.round(V.triangular(rng, 84, 96, 110));
        let c = 0, g = 0; const its = [];
        while (c < target && g++ < 200) { const it = sm.sample(rng); c += V.cellsOf(it); its.push(it); }
        vals.push(answerOf({ items: its, value: its.reduce((s, it) => s + it.p, 0) }, clue.id, text));
      }
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
      out[p] = { mean, sd: Math.max(sd, Math.max(500, 0.05 * Math.abs(mean)), 1) };
    }
    STAT_CACHE[key] = out;
    return out;
  }

  function plateWeightsForReveal(items, text, revItems, boxN) {
    const plates = ['low', 'mid', 'high'];
    const qualityVisible = /品质|完整信息/.test(text);
    const categoryLimited = /类藏品的轮廓/.test(text);
    const cpi = plateCPI(items);
    const logw = plates.map(p => {
      let lw = Math.log(V.PLATES.weights[p]);
      if (qualityVisible) {
        for (const it of revItems) lw += Math.log(Math.max(0.001, V.PLATES[p][it.q] || 0.001));
      } else if (categoryLimited) {
        const cat = (text.match(/(.+?)类藏品的/) || [])[1];
        const share = (PLATE_CAT_SHARE[p] && PLATE_CAT_SHARE[p][cat]) || 0.1;
        const expectN = Math.max(1, (boxN || 30) * share);
        lw += -0.5 * Math.pow((revItems.length - expectN) / Math.max(1, Math.sqrt(expectN)), 2);
      } else {
        const revCells = revItems.reduce((s2, it) => s2 + V.cellsOf(it), 0);
        const expectC = revItems.length * cpi[p];
        lw += -0.5 * Math.pow((revCells - expectC) / Math.max(2, Math.sqrt(revItems.length) * 1.4), 2);
      }
      return lw;
    });
    const mx = Math.max(...logw);
    const wts = logw.map(l => Math.exp(l - mx));
    const wSum = wts.reduce((a, b) => a + b, 0);
    return { wts, wSum, plates };
  }

  // 条件价值分布：按盘型后验采剩余件（+ 揭示件价值 / 统计组精确替换）
  function conditionalValues(opts) {
    const { items, venue, plateW, plates, revealed, statReplace, sims, rng } = opts;
    const alpha = V.ALPHA[venue] != null ? V.ALPHA[venue] : 0.65;
    const psam = {};
    for (const p of plates) psam[p] = V.buildSamplerPrior(items, V.PLATES[p], alpha);
    const revItems = revealed || [];
    const revValue = revItems.reduce((s, it) => s + it.p, 0);
    const revCells = revItems.reduce((s, it) => s + V.cellsOf(it), 0);
    const tri = (r, a, b, c) => { const u = r(), f = (b - a) / (c - a); return u < f ? a + Math.sqrt(u * (c - a) * (b - a)) : c - Math.sqrt((1 - u) * (c - a) * (c - b)); };
    const vals = [];
    for (let i = 0; i < sims; i++) {
      let u = rng() * plateW.wSum, pi = 0;
      for (let k = 0; k < plates.length; k++) { if (u < plateW.wts[k]) { pi = k; break; } u -= plateW.wts[k]; }
      const sm = psam[plates[pi]];
      const target = Math.max(0, Math.round(tri(rng, 84, 96, 110)) - revCells);
      let c = 0, val = revValue, g = 0;
      const its = [];
      while (c < target && g++ < 200) { const it = sm.sample(rng); c += V.cellsOf(it); val += it.p; its.push(it); }
      if (statReplace) {
        // 统计组精确替换（盘型已按答案选好，替换是小修正）
        const { groupType, groupKey, answer, mode } = statReplace;
        const grp = its.filter(it => groupType === 'q' ? it.q === groupKey : it.c === groupKey);
        const cur = grp.reduce((s, it) => s + it.p, 0);
        // mode 'avg'：目标是单件均价 ⇒ 替换值为 avg×该次采样的件数
        const targetVal = mode === 'avg' ? answer * grp.length : answer;
        val += targetVal - cur;
      }
      vals.push(Math.max(0, val));
    }
    return vals;
  }

  /**
   * worthAt — 珍贵/公共线索的举牌上限价（VOI）
   */
  function worthAt(opts) {
    init();
    const clue = CC.find(opts.clueText);
    if (!clue) return null;
    const text = opts.clueText;
    const venue = opts.venue || 'rich';
    const investment = opts.investment == null ? 150000 : opts.investment;
    const worlds = opts.worlds || 24;
    const simsPerWorld = opts.simsPerWorld || 800;
    const items = opts.items;
    const mix = V.buildMixtureSampler(items, venue);
    const rng = V.makeRng(opts.seed || 20261209);
    const isStat = clue.cat === '统计数值类';
    const isReveal = /^rand|^dir|^query/.test(clue.id);

    // 基线：无信息（价值盘混合先验，与条件分布同分布）
    const baseVals = [];
    for (let i = 0; i < (opts.simsBase || 6000); i++) {
      const target = Math.round(V.triangular(rng, 84, 96, 110));
      let c = 0, val = 0, g = 0;
      while (c < target && g++ < 200) { const it = mix.sample(rng); c += V.cellsOf(it); val += it.p; }
      baseVals.push(val);
    }
    const baseCurve = V.bidCurve({ values: baseVals, opponentBids: opts.opponentBids, investment });
    const evWithout = baseCurve.optimal.ev;

    // 统计类的盘型答案分布
    const stats = isStat ? plateAnswerStats(items, venue, clue, text) : null;

    const out = [];
    let evSum = 0, nOk = 0;
    for (let w = 0; w < worlds; w++) {
      // 世界盒（混合采样）
      const target = Math.round(V.triangular(rng, 84, 96, 110));
      let c = 0, g = 0; const its = [];
      while (c < target && g++ < 200) { const it = mix.sample(rng); c += V.cellsOf(it); its.push(it); }
      const box = { items: its, value: its.reduce((s, it) => s + it.p, 0) };
      if (box.items.length <= 4) continue;
      const answer = answerOf(box, clue.id, text);
      if (answer == null) continue;

      let plateW, revealed = null, statReplace = null;
      if (isStat) {
        plateW = {
          plates: ['low', 'mid', 'high'],
          wts: ['low', 'mid', 'high'].map(p => Math.exp(-0.5 * ((answer - stats[p].mean) / stats[p].sd) ** 2)),
          wSum: 0
        };
        plateW.wSum = plateW.wts.reduce((a, b) => a + b, 0);
        // 精确替换的组（品质/品类）
        const q = (text.match(/所有(.)级/) || [])[1];
        const cat = (text.match(/(.+?)类藏品的/) || [])[1];
        if (q && /总价值|平均单件价值|总占格/.test(text)) statReplace = { groupType: 'q', groupKey: q, answer };
        else if (cat && /总价值|平均单件价值/.test(text)) statReplace = { groupType: 'c', groupKey: cat, answer };
      } else if (isReveal) {
        revealed = answer.revealed || [];
        const pw = plateWeightsForReveal(items, text, revealed, box.items.length);
        plateW = { plates: pw.plates, wts: pw.wts, wSum: pw.wSum };
      } else continue;

      const vals = conditionalValues({
        items, venue, plateW, plates: plateW.plates, revealed, statReplace,
        sims: simsPerWorld, rng: V.makeRng((opts.seed || 0) + 100 + w)
      });
      const opp = opts.opponentsKnow ? vals : opts.opponentBids;
      let curve;
      if (opts.opponentsKnow) {
        // 对手也知道（竞争极限）：赢者诅咒修正——我出价 b 只在 V<b 时得拍，
        // E[V|V<b] < E[V]，知情对手下无人能折价赢 → EV 收敛到分红基线
        const sorted = vals.slice().sort((a, b) => a - b);
        const meanDiv = opp.reduce((s, w) => {
          let d = 0;
          for (const v of vals) d += Math.max(0, w - v);
          return s + V.DIV_SHARE * d / vals.length;
        }, 0) / opp.length;
        const evNoBid = meanDiv - investment;
        let best = { b: 0, ev: evNoBid, noBid: true };
        for (let b = 600000; b <= 12000000; b += 50000) {
          // E[V | V < b]（条件均值，赢者诅咒修正）
          let cnt = 0, csum = 0;
          for (const v of sorted) { if (v < b) { cnt++; csum += v; } else break; }
          if (!cnt) continue;
          const evWin = csum / cnt - b - investment;
          const winRate = cnt / vals.length;
          const ev = winRate * evWin + (1 - winRate) * (meanDiv - investment);
          if (ev > best.ev) best = { b, ev, winRate };
        }
        curve = { optimal: best };
      } else {
        curve = V.bidCurve({ values: vals, opponentBids: opp, investment });
      }
      out.push({ answer, ev: curve.optimal.ev });
      evSum += curve.optimal.ev;
      nOk++;
    }
    const evWith = nOk ? evSum / nOk : evWithout;
    return {
      clue, evWith, evWithout,
      maxBid: Math.max(0, Math.round((evWith - evWithout) / 1000) * 1000),
      worlds: out,
      sampleNote: `${nOk}/${worlds} 个世界有效`
    };
  }

  /**
   * rankPersonal — 个人线索 3 选 1（价格按品级分档 3,000/6,000/10,000，几乎必回本；按 VOI 排序）
   */
  function rankPersonal(opts) {
    const rows = [];
    for (const text of opts.candidates) {
      const r = worthAt(Object.assign({}, opts, { clueText: text, worlds: opts.worlds || 16, simsPerWorld: opts.simsPerWorld || 600 }));
      if (r) rows.push({ clue: text, id: r.clue.id, rating: r.clue.rating, voi: r.maxBid, evWith: r.evWith, evWithout: r.evWithout });
    }
    rows.sort((a, b) => b.voi - a.voi);
    return rows;
  }

  /**
   * worthPair — 两条线索的联合 VOI + 协同值（同一批世界，答案一致；可推对合并紧约束）
   * synergy = E[ev_ab] − E[ev_a] − E[ev_b] + evWithout
   */
  function worthPair(opts) {
    init();
    const a = CC.find(opts.clueTextA);
    const b = CC.find(opts.clueTextB);
    if (!a || !b) return null;
    const textA = opts.clueTextA, textB = opts.clueTextB;
    const venue = opts.venue || 'rich';
    const investment = opts.investment == null ? 150000 : opts.investment;
    const worlds = opts.worlds || 20;
    const simsPerWorld = opts.simsPerWorld || 600;
    const items = opts.items;
    const mix = V.buildMixtureSampler(items, venue);
    const rng = V.makeRng(opts.seed || 20261209);
    const baseVals = [];
    for (let i = 0; i < (opts.simsBase || 6000); i++) {
      const target = Math.round(V.triangular(rng, 84, 96, 110));
      let c = 0, val = 0, g = 0;
      while (c < target && g++ < 200) { const it = mix.sample(rng); c += V.cellsOf(it); val += it.p; }
      baseVals.push(val);
    }
    const baseCurve = V.bidCurve({ values: baseVals, opponentBids: opts.opponentBids, investment });
    const evWithout = baseCurve.optimal.ev;
    const statsA = a.cat === '统计数值类' ? plateAnswerStats(items, venue, a, textA) : null;
    const statsB = b.cat === '统计数值类' ? plateAnswerStats(items, venue, b, textB) : null;

    let sA = 0, sB = 0, sAB = 0, nOk = 0;
    for (let w = 0; w < worlds; w++) {
      const target = Math.round(V.triangular(rng, 84, 96, 110));
      let c = 0, g = 0; const its = [];
      while (c < target && g++ < 200) { const it = mix.sample(rng); c += V.cellsOf(it); its.push(it); }
      const box = { items: its, value: its.reduce((s, it) => s + it.p, 0) };
      if (box.items.length <= 4) continue;
      const ansA = answerOf(box, a.id, textA);
      const ansB = answerOf(box, b.id, textB);
      if (ansA == null || ansB == null) continue;

      // 各自盘型后验
      const pwA = statsA ? ['low', 'mid', 'high'].map(p => Math.exp(-0.5 * ((ansA - statsA[p].mean) / statsA[p].sd) ** 2))
        : plateWeightsForReveal(items, textA, (ansA.revealed || []), box.items.length);
      const pwB = statsB ? ['low', 'mid', 'high'].map(p => Math.exp(-0.5 * ((ansB - statsB[p].mean) / statsB[p].sd) ** 2))
        : plateWeightsForReveal(items, textB, (ansB.revealed || []), box.items.length);
      const norm = w => { const s = w.reduce((x, y) => x + y, 0) || 1; return w.map(x => x / s); };
      const nA = norm(pwA), nB = norm(pwB);
      // 联合盘型后验 ≈ 逐盘乘积（答案在给定盘型下独立）
      const plates = ['low', 'mid', 'high'];
      const wJ = plates.map(p => nA[plates.indexOf(p)] * nB[plates.indexOf(p)]);
      const wJs = wJ.reduce((x, y) => x + y, 0) || 1;
      const plateWJ = { plates, wts: wJ.map(x => x / wJs * 3), wSum: 3 };

      const cond = (plateW, revealed, statReplace) => conditionalValues({
        items, venue, plateW, plates: plateW.plates, revealed, statReplace,
        sims: simsPerWorld, rng: V.makeRng((opts.seed || 0) + 500 + w)
      });
      const statReplA = statsA ? makeReplace(textA, ansA) : null;
      const statReplB = statsB ? makeReplace(textB, ansB) : null;
      const revA = ansA.revealed || [], revB = ansB.revealed || [];
      const evA = V.bidCurve({ values: cond({ plates: ['low', 'mid', 'high'], wts: nA, wSum: 3 }, revA, statReplA), opponentBids: opts.opponentBids, investment }).optimal.ev;
      const evB = V.bidCurve({ values: cond({ plates: ['low', 'mid', 'high'], wts: nB, wSum: 3 }, revB, statReplB), opponentBids: opts.opponentBids, investment }).optimal.ev;
      // 联合：两组揭示件并集 + 两组统计替换（或可推合并）
      const revealed = [...new Set([...revA, ...revB])];
      let statReplace = null;
      if (statReplA && statReplB && statReplA.groupKey === statReplB.groupKey && statReplA.groupType === statReplB.groupType) {
        // 可推对（同组）：avg+count ⇒ total（紧）
        statReplace = { groupType: statReplA.groupType, groupKey: statReplA.groupKey, answer: makeMerged(statReplA, statReplB, textA, textB), mode: 'total' };
      } else if (statReplA) statReplace = statReplA;
      else if (statReplB) statReplace = statReplB;
      const evAB = V.bidCurve({ values: cond(plateWJ, revealed, statReplace), opponentBids: opts.opponentBids, investment }).optimal.ev;
      sA += evA; sB += evB; sAB += evAB; nOk++;
    }
    if (!nOk) return null;
    const eA = sA / nOk, eB = sB / nOk, eAB = sAB / nOk;
    const voiA = eA - evWithout, voiB = eB - evWithout, voiAB = eAB - evWithout;
    return {
      a, b, evWithout,
      voiA: Math.max(0, Math.round(voiA)), voiB: Math.max(0, Math.round(voiB)),
      joint: Math.max(0, Math.round(voiAB)),
      synergy: Math.round(voiAB - voiA - voiB),
      sampleNote: `${nOk}/${worlds} 个世界有效`
    };
  }

  function makeReplace(text, answer) {
    const q = (text.match(/所有(.)级/) || [])[1];
    const cat = (text.match(/(.+?)类藏品的/) || [])[1];
    if (q && /总价值|总占格/.test(text)) return { groupType: 'q', groupKey: q, answer, mode: 'total' };
    if (q && /平均单件价值/.test(text)) return { groupType: 'q', groupKey: q, answer, mode: 'avg' };
    if (cat && /总价值/.test(text)) return { groupType: 'c', groupKey: cat, answer, mode: 'total' };
    if (cat && /平均单件价值/.test(text)) return { groupType: 'c', groupKey: cat, answer, mode: 'avg' };
    return null;
  }
  // 可推合并：avg+count ⇒ total（紧）；total+count ⇒ avg（紧）
  function makeMerged(rA, rB, textA, textB) {
    const isAvgA = /平均单件价值/.test(textA), isAvgB = /平均单件价值/.test(textB);
    const isCntA = /总数量/.test(textA), isCntB = /总数量/.test(textB);
    if (isAvgA && isCntB) return rA.answer * rB.answer;
    if (isAvgB && isCntA) return rB.answer * rA.answer;
    if (/总价值/.test(textA) && isCntB) return rA.answer / Math.max(1, rB.answer);
    if (/总价值/.test(textB) && isCntA) return rB.answer / Math.max(1, rA.answer);
    return rA.answer; // 兜底
  }

  const api = { worthAt, rankPersonal, worthPair, answerOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.CLUE_ECONOMY = api;
})(typeof window !== 'undefined' ? window : globalThis);
