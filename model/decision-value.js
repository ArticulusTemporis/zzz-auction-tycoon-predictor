/* decision-value.js — 决策要素统一量化入口（页面可引：window.DECISION_VALUE）
 * 依赖：valuation.js + clue-catalog.js + clue-economy.js + agent-matrix.js
 *
 * 把所有决策要素量化为「随信息更新的单一数值」：
 *   decisionValue({kind:'clue',  clueText, source})      → { total, voi, mask, rating }
 *   decisionValue({kind:'pair',  clueTextA, clueTextB})  → { total, synergy, voiA, voiB, joint, derivable }
 *   decisionValue({kind:'agent', agentId, round})        → { total, grab, breakdown }
 *
 * 数值语义：
 *   voi   线索对己价值：只有我知道时的举牌上限价（worthAt.maxBid）
 *   mask  战术遮蔽价值：voi − VOI(对手也知道)。公共/共享线索 mask≈0；私人线索 mask≈voi
 *   total 实际局面下的净价值：私人/竞拍/偷窃线索=voi；公共线索=voiIfKnown（≈0，信息共享无优势）
 *   synergy 组合协同：联合 VOI − 单条 VOI 之和（>0 有协同，如 均价×数量⇒总价值）
 *   grab  角色抢拍/信息收益：技能钩子的期望 VOI（随回合衰减）
 */
(function (global) {
  'use strict';

  let V, CE, CC, AM;
  function init() {
    if (V) return;
    const req = id => (typeof module !== 'undefined' && module.exports) ? require(id) : global[id.toUpperCase().replace(/-/g, '_')] || global[id];
    V = global.VALUATION || require('./valuation.js');
    CC = global.CLUE_CATALOG || require('./clue-catalog.js');
    CE = global.CLUE_ECONOMY || require('./clue-economy.js');
    AM = global.AGENT_MATRIX || require('./agent-matrix.js');
  }

  // 线索来源 → 对手是否同步获知（公共=是；个人/竞拍/偷窃=否）
  const SOURCE_PUBLIC = { public: true, 公共: true, 公共线索: true };

  /** 线索价值三元组：{voi, mask, total} */
  function clueValue(opts) {
    init();
    const base = {
      items: opts.items, opponentBids: opts.opponentBids, investment: opts.investment,
      currentConstraints: opts.currentConstraints, venue: opts.venue,
      worlds: opts.worlds || 12, simsPerWorld: opts.simsPerWorld || 800, seed: opts.seed
    };
    const rPriv = CE.worthAt(Object.assign({}, base, { clueText: opts.clueText, opponentsKnow: false }));
    if (!rPriv) return null;
    const isPublic = SOURCE_PUBLIC[(opts.source || '').toLowerCase()] || opts.source === '珍贵' || opts.public === true;
    let voiIfKnown = null;
    if (isPublic) {
      const rPub = CE.worthAt(Object.assign({}, base, { clueText: opts.clueText, opponentsKnow: true }));
      voiIfKnown = rPub ? rPub.maxBid : 0;
    }
    const voi = rPriv.maxBid;
    const mask = isPublic ? Math.max(0, voi - (voiIfKnown || 0)) : voi;
    const total = isPublic ? (voiIfKnown || 0) : voi;
    return {
      kind: 'clue', clue: rPriv.clue, source: opts.source || 'personal',
      voi, mask, total, voiIfKnown,
      rating: rPriv.clue.rating,
      note: isPublic ? '公共线索：对手同步获知，遮蔽价值≈0，total=知情均衡价值' : '私人线索：信息不对称全额归我，total=voi'
    };
  }

  /** 组合协同：synergy + 可推关系检测 */
  function pairValue(opts) {
    init();
    const r = CE.worthPair({
      clueTextA: opts.clueTextA, clueTextB: opts.clueTextB,
      items: opts.items, opponentBids: opts.opponentBids, investment: opts.investment,
      currentConstraints: opts.currentConstraints, venue: opts.venue,
      worlds: opts.worlds || 16, simsPerWorld: opts.simsPerWorld || 1000, seed: opts.seed
    });
    if (!r) return null;
    const derivable = DERIVABLE.find(d =>
      (d.a === r.a.id && d.b === r.b.id) || (d.a === r.b.id && d.b === r.a.id));
    return {
      kind: 'pair', a: r.a, b: r.b,
      voiA: r.voiA, voiB: r.voiB, joint: r.joint,
      synergy: r.synergy,
      total: r.joint, // 组合总价值 = 联合 VOI
      derivable: derivable || null,
      note: derivable ? `可推：${derivable.derive}（协同为结构性，必为正）`
        : r.synergy > 5000 ? '统计协同：两条线索联合收窄 > 各自之和'
        : r.synergy > -5000 ? '近似独立' : '信息冗余（部分重叠）',
      sampleNote: r.sampleNote
    };
  }

  // 可推关系表（内置常见组合：两条线索能推出第三条统计量 ⇒ 协同为结构性）
  const DERIVABLE = [
    { a: 'stat-category-avg', b: 'stat-category-count', derive: '品类均价 × 品类件数 ⇒ 品类总价值（用户例：音像均价×数量）', out: 'stat-category-value' },
    { a: 'stat-category-value', b: 'stat-category-count', derive: '品类总价值 ÷ 品类件数 ⇒ 品类均价', out: 'stat-category-avg' },
    { a: 'stat-category-value', b: 'stat-category-avg', derive: '总价值 ÷ 均价 ⇒ 品类件数', out: 'stat-category-count' },
    { a: 'stat-quality-avg', b: 'stat-quality-count', derive: '品质均价 × 品质件数 ⇒ 品质总价值', out: 'stat-quality-value' },
    { a: 'stat-quality-value', b: 'stat-quality-count', derive: '品质总价值 ÷ 品质件数 ⇒ 品质均价', out: 'stat-quality-avg' },
    { a: 'stat-quality-value', b: 'stat-quality-avg', derive: '总价值 ÷ 均价 ⇒ 品质件数', out: 'stat-quality-count' }
  ];

  /** 角色抢拍/信息收益：grabEV(agentId, round) → 数值（随回合衰减） */
  function grabEV(opts) {
    init();
    const agentId = opts.agentId;
    const round = opts.round || 1;
    const base = {
      items: opts.items, opponentBids: opts.opponentBids, investment: opts.investment,
      currentConstraints: opts.currentConstraints, venue: opts.venue,
      worlds: opts.worlds || 8, simsPerWorld: opts.simsPerWorld || 600, seed: opts.seed
    };
    const voi = t => { const r = CE.worthAt(Object.assign({}, base, { clueText: t })); return r ? r.maxBid : 0; };
    // 代表性线索 VOI（缓存级：一次 worthAt 代表一类）
    const voiStatQ = voi('所有S级藏品的总价值为?');        // 强统计（品质总价值）
    const voiQualityN = voi('随机显示6件藏品的品质。');      // 品质揭示（N=6）
    const voiOutline = voi('随机显示6件藏品的轮廓。');        // 轮廓（弱）
    const voiCatOutline = Math.max(voi('显示收藏纪念类藏品的轮廓。'), 150000); // 类型限定轮廓：模型≈0 但历史拍卖价 26.5 万（全场最高线索价）——取市场锚定下限
    const voiZCount = voi('所有Z级藏品的总数量为?件。');      // Z 件数（盘型信号）
    const voiCatValue = voi('音像文件类藏品的总价值为?');     // 品类总价值
    // 个人线索期望 VOI：按出现频率加权（统计/品质/轮廓）× 星级折扣（个人线索多为 3~4 星）
    const avgPersonal = (voiStatQ * 0.4 + voiQualityN * 0.3 + voiOutline * 0.3) * 0.7;
    const avgRandom = avgPersonal * 0.6; // 随机线索（抢拍/偷窃所得）质量再打 6 折

    let grab = 0;
    const breakdown = [];
    const add = (label, v) => { grab += v; breakdown.push({ label, value: Math.round(v) }); };
    switch (agentId) {
      case 'kafka':     add('开局知 Z 数（盘型后验）', voiZCount); break;
      case 'nangongyu': add('珠宝轮廓（高盘品类信号）', voiCatOutline); add('收藏轮廓（高盘品类信号）', voiCatOutline * 0.8); break;
      case 'ellen':     add('R1 收藏总数', voiZCount * 0.9); add('R2~4 收藏渐进（价值+轮廓）', voiCatValue * 0.8 + voiCatOutline); break;
      case 'wanzhou':   add('4星+ 个人线索（每轮 E[VOI]×1.5）', avgPersonal * 1.5 * Math.max(1, 4 - round)); break;
      case 'pelois':    add('3 条免费个人线索', avgPersonal * 3); break;
      case 'fiona':     add('R1 多买 1 条', avgPersonal); add('R2~4 抢拍各送 2 条随机线索', avgRandom * 2 * Math.max(0, 4 - Math.max(round, 1))); break;
      case 'severian':  add('每拍得线索+2 件完整信息', voiQualityN * 1.2); break;
      case 'yeshunguang': add('R1~3 各 1 品类全揭示（3 类）', (voiCatValue + voiCatOutline) * 1.2); break;
      case 'remiel':    add('R4 全品质（终拍前盘型确定）', voiQualityN * 2 * (round <= 4 ? 1 : 0)); break;
      case 'miyabi':    add('C/B/A 逐级全揭示（低盘检测器，C/B/A=低盘主体）', voiQualityN * 1.2 * Math.max(1, 4 - round)); break;
      case 'vivian':    add('R2/R3 各偷 1 条（随机质量）', avgRandom * (round <= 3 ? 1 : 0.5)); break;
      case 'nicole':    add('R1/R2 品类品质 + R4 轮廓', voiCatOutline * 0.8 + voiOutline); break;
      default: return null;
    }
    // 抢拍流加成：抢拍本身的价值（先手期权）由策略层（agent-matrix）评估，这里只算信息收益
    return { kind: 'agent', agentId, round, grab: Math.round(grab), breakdown, note: '信息收益量化（抢拍先手期权未计入，见 agent-matrix.js 策略矩阵）' };
  }

  /** 统一入口 */
  function decisionValue(opts) {
    if (opts.kind === 'clue') return clueValue(opts);
    if (opts.kind === 'pair') return pairValue(opts);
    if (opts.kind === 'agent') return grabEV(opts);
    return null;
  }

  const api = { decisionValue, clueValue, pairValue, grabEV, DERIVABLE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.DECISION_VALUE = api;
})(typeof window !== 'undefined' ? window : globalThis);
