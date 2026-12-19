/* clue-catalog.js — 拍卖大亨线索总目录（页面可引：window.CLUE_CATALOG）
 * 数据来源：research/stream/观察笔记.md §3/§14（逐字归纳）+ dataset.jsonl 线索记录（1997 帧）
 * 信息价值评级依据：能否收窄估值分布——统计类 > 定向/全类揭示 > 随机揭示品质 > 轮廓/品类
 * panel: 板面=棋盘揭示 / table=表格统计面板 / cand=珍贵候选列表 / log=记录面板
 * model: 对接 valuation.js / avg-reverse.js 的约束类型
 */
(function (global) {
  'use strict';

  const RATING_ORDER = { high: 0, mid: 1, low: 2, trap: 3 };

  // 每条：id / 原文措辞（?为占位，购后写答案）/ 揭示什么 / 评级 / 理由 / 填充面板 / 模型对接
  const CATALOG = [
    // ---- C. 统计数值类（信息价值最高：直接收窄分布） ----
    { id: 'stat-quality-value', cat: '统计数值类', text: '所有X级藏品的总价值为X。', reveals: '某品质的总价值（精确值）', rating: 'high',
      reason: '直接给出品质价值约束——模型精确替换，P10 立即抬升（第3局 S=3.86M 实证）', panel: 'table/log', model: 'constraints.qualityValue' },
    { id: 'stat-quality-count', cat: '统计数值类', text: '所有X级藏品的总数量为?件。', reveals: '某品质的件数', rating: 'high',
      reason: '件数和>4 ⇒ 强制常规盒（退化盒排除）；S≥6 件直接抬高高盘概率', panel: 'table', model: 'constraints.qualityCount' },
    { id: 'stat-quality-cells', cat: '统计数值类', text: '所有X级藏品的总占格数为?格。', reveals: '某品质的总占格', rating: 'high',
      reason: '品质件数×占格联合约束（如 Z 总占格 12 格 ⇒ Z 大件少），收窄价值上限', panel: 'table', model: 'constraints.qualityCells' },
    { id: 'stat-quality-avg', cat: '统计数值类', text: '所有X级藏品的平均单件价值为?', reveals: '某品质的平均单价', rating: 'high',
      reason: '均价软权重（对数高斯），多条品质均价叠加可近似定位盘型', panel: 'table', model: 'avgClues' },
    { id: 'stat-cells-avg', cat: '统计数值类', text: '所有占格恰好为N格的藏品，其平均单价价值为X。', reveals: '某占格档的均价（公共线索最常见，保留两位小数）', rating: 'high',
      reason: '按占格分组的均价——直接约束「大件价值密度」，收窄 P50', panel: 'table/log', model: 'avgClues(cells)' },
    { id: 'stat-cells-avg-q', cat: '统计数值类', text: '所有占格恰好为N格的藏品，其平均单件价值为?', reveals: '同上（拍卖措辞变体）', rating: 'high',
      reason: '同上', panel: 'table', model: 'avgClues(cells)' },
    { id: 'stat-category-count', cat: '统计数值类', text: 'XX类藏品的总数量为?件。', reveals: '某品类的件数', rating: 'high',
      reason: '品类件数（高盘收藏 17% vs 低盘 7%——件数即盘型信号）；与品类均价组合可推总价值', panel: 'table', model: 'constraints.categoryCount' },
    { id: 'stat-category-value', cat: '统计数值类', text: 'XX类藏品的总价值为X。', reveals: '某品类的总价值', rating: 'high',
      reason: '品类价值约束（精确替换）；音像文件=高价品类，其总价值是盘型强信号', panel: 'table/log', model: 'constraints.categoryValue' },
    { id: 'stat-category-avg', cat: '统计数值类', text: 'XX类藏品的平均单件价值为X。', reveals: '某品类的平均单价', rating: 'high',
      reason: '品类均价（如音像 362,600 → 低盘概率升），盘型后验的直接证据', panel: 'table/log', model: 'avgClues(category)' },
    { id: 'stat-cells-avg-all', cat: '统计数值类', text: '所有藏品占格每格的均价为?', reveals: '全场每格均价', rating: 'mid',
      reason: '全场价值/总格的约束，中等收窄', panel: 'table', model: 'avgClues(per-cell)' },
    // ---- B. 定向/全类揭示类 ----
    { id: 'dir-full-category-all', cat: '定向揭示类', text: '已揭示XX类下全部藏品的品质与品类信息。', reveals: '整类全部件的品质+品类（一次性点亮）', rating: 'high',
      reason: '一次点亮整类=该品类全部件的品质分布已知，直接算品类价值约束', panel: '板面+log', model: 'constraints.qualityCount(品类内)' },
    { id: 'dir-fullinfo-category-all', cat: '定向揭示类', text: '已揭示XX类下藏品的完整信息。', reveals: '整类全部件的真实贴图+价值（信息量最大，5星）', rating: 'high',
      reason: '整类逐件价值已知 ⇒ 品类价值精确，且占格全知', panel: '板面(贴图)+log', model: 'revealed + categoryValue' },
    { id: 'dir-outline-category', cat: '定向揭示类', text: '显示XX类藏品的轮廓。', reveals: '某品类的轮廓（占格/形状）', rating: 'mid',
      reason: '品类+占格联合信息（如收藏纪念轮廓→大件位置），但对价值分布收窄有限', panel: '板面', model: 'revealedCells(品类)' },
    { id: 'dir-outline-quality-all', cat: '定向揭示类', text: '显示所有C级藏品的轮廓。', reveals: '某品质全部件的轮廓', rating: 'mid',
      reason: '品质件数+占格可见，价值仍需均价推算', panel: '板面', model: 'revealedCells(品质)' },
    { id: 'dir-extreme-value', cat: '定向揭示类', text: '随机显示1件最高价值藏品的轮廓和品类。', reveals: '最贵单件的轮廓+品类（或仅品质/品类）', rating: 'mid',
      reason: '定位盒内最高价件——高盘信号（最贵件≥1M ⇒ 高盘概率大增）', panel: '板面', model: 'revealed(极值件)' },
    { id: 'dir-extreme-cells', cat: '定向揭示类', text: '随机显示1件占格最多藏品的品质和轮廓。', reveals: '最大件的品质+轮廓（或仅品质）', rating: 'mid',
      reason: '最大件品质是强信号（Z/S 大件=高盘）', panel: '板面', model: 'revealed(最大件)' },
    // ---- A. 随机揭示类 ----
    { id: 'rand-fullinfo', cat: '随机揭示类', text: '随机显示N件藏品的完整信息。', reveals: 'N=1~2 件的真实贴图+价值（5星）', rating: 'mid',
      reason: '逐件价值已知（revealed 直加），但 N 小、覆盖低', panel: '板面(贴图)', model: 'revealed' },
    { id: 'rand-quality', cat: '随机揭示类', text: '随机显示N件藏品的品质。', reveals: 'N=1~6 件的品质色', rating: 'mid',
      reason: '品质计数→品质先验后验（如 6 件全 S ⇒ 高盘），N 大时价值高', panel: '板面', model: 'revealedCount + qualityCount' },
    { id: 'rand-quality-category', cat: '随机揭示类', text: '随机显示N件藏品的品质和品类。', reveals: 'N 件的品质+品类', rating: 'mid',
      reason: '品质×品类联合计数，约束更强', panel: '板面', model: 'revealed + qualityCount' },
    { id: 'rand-quality-outline', cat: '随机揭示类', text: '随机显示N件藏品的品质和轮廓。', reveals: 'N 件的品质+轮廓', rating: 'mid',
      reason: '品质+占格，件价值可估', panel: '板面', model: 'revealed' },
    { id: 'rand-outline-category', cat: '随机揭示类', text: '随机显示N件藏品的轮廓和品类。', reveals: 'N 件的轮廓+品类（公共线索常见）', rating: 'low',
      reason: '轮廓/品类不直接给价值——收窄有限，但件数计数助估盒规模', panel: '板面', model: 'revealedCells + categoryCount' },
    { id: 'rand-outline', cat: '随机揭示类', text: '随机显示N件藏品的轮廓。', reveals: 'N 件的轮廓（虚线→实线）', rating: 'low',
      reason: '只知占格不知价值，收窄最弱（拍卖价也最低：3k~5k）', panel: '板面', model: 'revealedCells' },
    { id: 'rand-category', cat: '随机揭示类', text: '随机显示N件藏品的品类。', reveals: 'N 件的品类图标', rating: 'low',
      reason: '品类分布计数，间接信号', panel: '板面', model: 'categoryCount' },
    { id: 'rand-triple', cat: '随机揭示类', text: '随机显示N件藏品的轮廓、品质和品类。', reveals: 'N 件三要素（接近完整信息）', rating: 'mid',
      reason: '三合一≈逐件可估价值，N=6 时信息量大', panel: '板面', model: 'revealed' },
    // ---- D. 单件查询类 ----
    { id: 'query-maxquality-cells', cat: '单件查询类', text: '随机1件最高品质藏品的占格数为X格。', reveals: '最高品质件的占格', rating: 'mid',
      reason: '最高品质件的规格（Z 1×1 vs Z 2×3 价值差数倍）', panel: 'log', model: 'revealed(最高品质件)' },
    { id: 'query-maxquality-value', cat: '单件查询类', text: '随机1件最高品质藏品的价值为?', reveals: '最高品质件的价值', rating: 'mid',
      reason: '最贵 S/Z 件的价值——高盘强信号', panel: 'log', model: 'revealed(最高品质件)' },
    { id: 'query-maxcells-value', cat: '单件查询类', text: '随机1件占格最多藏品的价值为?', reveals: '最大件的价值', rating: 'mid',
      reason: '大件价值定位', panel: 'log', model: 'revealed(最大件)' },
    // ---- E. 干扰/博弈类 ----
    { id: 'steal', cat: '干扰/博弈类', text: '随机获得1名其他玩家的1条线索结果（仅个人/竞拍线索）。', reveals: '他人已购线索的复制', rating: 'mid',
      reason: '信息量=被复制线索的价值（随机）；出现频率高（33 局记录中反复出现）', panel: 'log', model: '随被复制线索' },
    // ---- 特殊：珍贵候选列表（陷阱） ----
    { id: 'precious-candidates', cat: '特殊（陷阱）', text: '珍贵线索「可能为以下藏品:」候选列表 + 所有藏品平均价值', reveals: '固定目录按类型+品质过滤的价目表', rating: 'trap',
      reason: '★候选列表=固定物品目录，与盒内实物无关（4 个直播值精确命中目录组均价，第11局盒值300 仍显示完整目录）——信息量≈0，勿据其出价', panel: 'cand', model: 'identifyCandidateGroup() 识别' }
  ].sort((a, b) => RATING_ORDER[a.rating] - RATING_ORDER[b.rating]);

  // 按来源的价格参考（dataset.jsonl 16 条拍卖记录 + 观察）
  const PRICE_REF = {
    '统计数值类': { range: [2000, 30000], note: '统计类最受欢迎（5星统计 3 万级），流拍多为 3 星小统计' },
    '定向揭示类': { range: [20000, 265000], note: '「显示收藏纪念类轮廓」拍出 265k（全场最高线索价）——类型限定+轮廓=强信息' },
    '随机揭示类': { range: [3000, 10000], note: '轮廓类 3k~5k、品质类 10k~25k' },
    '单件查询类': { range: [3000, 6000], note: '3k~6k' },
    '干扰/博弈类': { range: null, note: '观察样本无成交价' },
    '特殊（陷阱）': { range: null, note: '珍贵线索为免费候选面板，非拍卖品' }
  };

  // 个人线索 3 选 1 的选法（价格按品级分档 3,000/6,000/10,000——引导预览 2/5 截图；几乎必回本）
  const PERSONAL_PICK_RULES = [
    '优先「统计数值类」且维度未揭示的——一条品质总价值/件数直接进模型约束（qualityValue/qualityCount）',
    '其次「全类揭示/完整信息」——一次点亮整类，品类价值精确',
    '再次「随机显示N件品质」（N≥4）——品质计数更新盘型后验',
    '轮廓/品类类只在表格区未点亮时选（点亮棋盘占格）',
    '永远不选：珍贵候选列表类（陷阱，见 precious-candidates）'
  ];

  // 关键词匹配器（按 id）：措辞变体多，用特征词组合而非前缀
  const MATCHERS = [
    ['stat-quality-value', /所有.*级藏品的总价值/],
    ['stat-quality-count', /所有.*级藏品的总数量/],
    ['stat-quality-cells', /所有.*级藏品的总占格数/],
    ['stat-quality-avg', /所有.*级藏品的平均单件价值/],
    ['stat-cells-avg', /所有占格恰好为.*格.*平均单价价值/],
    ['stat-cells-avg-q', /所有占格恰好为.*格.*平均单件价值/],
    ['stat-category-count', /类藏品的总数量/],
    ['stat-category-value', /类藏品的总价值/],
    ['stat-category-avg', /类藏品的平均单件价值/],
    ['stat-cells-avg-all', /每格的均价/],
    ['dir-full-category-all', /已揭示.*类下全部藏品的品质与品类/],
    ['dir-fullinfo-category-all', /已揭示.*类下藏品的完整信息/],
    ['dir-outline-category', /显示.*类藏品的轮廓/],
    ['dir-outline-quality-all', /显示所有.*级藏品的轮廓/],
    ['dir-extreme-value', /最高价值藏品的/],
    ['dir-extreme-cells', /占格最多藏品的/],
    ['rand-fullinfo', /完整信息/],
    ['rand-triple', /轮廓、品质和品类|品质、轮廓和品类/],
    ['rand-quality-category', /品质和品类|品质和轮廓/],
    ['rand-quality-outline', /品质和轮廓|轮廓和品质/],
    ['rand-outline-category', /轮廓和品类|轮廓、品质/],
    ['rand-quality', /藏品的品质/],
    ['rand-outline', /藏品的轮廓/],
    ['rand-category', /藏品的品类/],
    ['query-maxquality-cells', /最高品质藏品的占格数/],
    ['query-maxquality-value', /最高品质藏品的价值/],
    ['query-maxcells-value', /占格最多藏品的价值/],
    ['steal', /随机获得1名其他玩家/],
    ['precious-candidates', /可能为以下藏品|所有藏品平均价值/]
  ];

  const api = {
    CATALOG,
    PRICE_REF,
    PERSONAL_PICK_RULES,
    byRating: rating => CATALOG.filter(c => c.rating === rating),
    byCat: cat => CATALOG.filter(c => c.cat === cat),
    /** 措辞 → 目录条目（关键词匹配，返回首个命中） */
    find: text => {
      const t = String(text || '');
      for (const [id, re] of MATCHERS) if (re.test(t)) return CATALOG.find(c => c.id === id) || null;
      return null;
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.CLUE_CATALOG = api;
})(typeof window !== 'undefined' ? window : globalThis);
