/* agent-matrix.js — 代理人（竞拍角色）组合推荐矩阵（页面可引：window.AGENT_MATRIX）
 * 技能数据：research/refs/github/kinggod_hero_skills.py（kinggod 双源技能表）
 * 推荐依据：技能提供的信息 → 价值盘后验（platePosterior）→ VOI/出价模型的增益
 * 我方策略：steady 稳健流 / greedy 贪心流 / rush 抢拍流
 */
(function (global) {
  'use strict';

  const STRATEGIES = {
    steady: {
      name: '稳健流', desc: '信息驱动：盘型后验指向高盘才出手，否则吃 25% 分红',
      bid: '出价上限 = min(Terry, 0.88×P50)；无高盘证据不出价'
    },
    greedy: {
      name: '贪心流', desc: '最大化信息：线索买满、竞拍积极参与，等高盘证据重仓',
      bid: '强统计线索 ≤ VOI（约 16 万）就拍；高盘证据 → 出价可到对手成交价上限'
    },
    rush: {
      name: '抢拍流', desc: 'R2/R3 抢拍（30 万/20 万），用先验+部分信息快速锁定',
      bid: '抢拍后信息少，按先验 P50 折 8 折以内出价；依赖角色技能补信息'
    }
  };

  // 12 竞拍人：技能 → 模型钩子（提供什么信息/盘型证据）
  const AGENTS = [
    { id: 'kafka', name: '卡芙卡', skill: 'Z级检测', summary: 'R1 获知 Z 级藏品的数量',
      hook: 'Z 件数 → 高盘直接后验（高盘 Z 占 8.5%，Z≥2 ⇒ 高盘概率大增；Z=0 ⇒ 低盘）',
      evidence: 'platePosterior 强更新（开局即得）', infoLevel: 3 },
    { id: 'nangongyu', name: '南宫羽', skill: '贵重检测', summary: 'R1 显示珠宝+收藏纪念全部轮廓',
      hook: '珠宝/收藏是高盘特征品类（高盘收藏 17% vs 低盘 7%）——大件数量直接看盘型',
      evidence: '品类大件计数 → 盘型后验', infoLevel: 3 },
    { id: 'ellen', name: '艾莲·乔', skill: '收藏揭示', summary: 'R1 收藏总数；R2 轮廓；R3 品质品类；R4 1/3 完整信息',
      hook: '收藏全链路：R1 总数+R3 品质 ⇒ 收藏价值可估（高盘信号）', evidence: 'categoryValue(收藏) 渐进', infoLevel: 3 },
    { id: 'wanzhou', name: '挽昼', skill: '高阶线索', summary: '个人线索只刷 4 星及以上',
      hook: '4星+ 统计线索概率大增 ⇒ VOI 选线索（强统计 maxBid≈16万 vs 固定价 6千）',
      evidence: 'rankPersonal 配合', infoLevel: 2 },
    { id: 'yeshunguang', name: '叶瞬光', skill: '品类揭示', summary: 'R1/2/3 各 1 品类全部轮廓+品质',
      hook: '3 品类价值渐知（优先音像/工业=高价品类）', evidence: 'categoryValue×3', infoLevel: 2 },
    { id: 'severian', name: '赛维里安·洛威尔', skill: '额外揭示', summary: '每次拍得线索额外显示 2 件完整信息',
      hook: '竞拍线索+2 件完整信息 ⇒ 拍线索的 VOI 放大（每条+2 revealed）', evidence: 'revealed 放大', infoLevel: 2 },
    { id: 'pelois', name: '佩洛伊斯', skill: '免费线索', summary: '累计免费额外选购 3 条',
      hook: '3 条免费个人线索 = 3×VOI（选统计类，每条期望提升数万~十余万）', evidence: 'rankPersonal×3', infoLevel: 2 },
    { id: 'fiona', name: '菲欧妮·蕾法爱菈', skill: '额外线索', summary: 'R1 多买 1 条；R2~4 抢拍送 2 条随机线索',
      hook: '唯一弥补抢拍信息劣势的角色：抢拍送 2 条随机线索（随机质量，期望 VOI 中等）', evidence: 'rush 流专属', infoLevel: 2 },
    { id: 'miyabi', name: '星见雅', skill: '逐级揭示', summary: 'R1/2/3 依次显示全部 C/B/A 轮廓+品质',
      hook: 'C/B/A 是低盘主体（低盘 82%）——C/B/A 构成已知 ⇒ 低盘检测器；Z/S 仍未知（高盘不确定）', evidence: '低盘确认（排除法）', infoLevel: 2 },
    { id: 'remiel', name: '蕾米埃尔·丹', skill: '品质全显', summary: 'R4 开始时显示全部藏品的品质',
      hook: '终拍前全品质可见 ⇒ S/Z 总数已知 → 盘型几乎确定；但 R4 才给，只能用于最终出价', evidence: 'platePosterior 强更新（终拍前）', infoLevel: 2 },
    { id: 'vivian', name: '薇薇安·班希', skill: '线索窃取', summary: 'R2/R3 各随机偷 1 条他人线索',
      hook: '免费复制（随机质量）——期望 VOI 正但方差大', evidence: '随机线索', infoLevel: 1 },
    { id: 'nicole', name: '妮可·德玛拉', skill: '轮廓透视', summary: 'R1/R2 各 1 品类品质品类；R4 品质已知件轮廓',
      hook: '中等信息量，R4 轮廓补全', evidence: '品类计数', infoLevel: 1 }
  ];

  // 推荐矩阵：STRATEGY × AGENT → {stars 1-5, reason}
  const MATRIX = {
    steady: {
      kafka:      { stars: 5, reason: '开局知 Z 数 → 高盘后验直接更新，稳健流的核心是「确认高盘才出手」' },
      nangongyu:  { stars: 5, reason: '珠宝/收藏大件开局可见——高盘特征品类计数，最便宜的盘型检测器' },
      ellen:      { stars: 4, reason: '收藏全链路渐进确认高盘，R3 即可决策' },
      remiel:     { stars: 4, reason: 'R4 全品质=终拍前盘型确定，稳健流出手的最后确认（但之前只能吃分红）' },
      miyabi:     { stars: 4, reason: 'C/B/A 全知=低盘排除法：C/B/A 少 ⇒ 高盘，逻辑与稳健流互补' },
      yeshunguang:{ stars: 3, reason: '3 品类渐知，优先出音像/工业时价值高' },
      wanzhou:    { stars: 3, reason: '4星+ 线索提高 VOI/价格比，但稳健流本就少买线索' },
      pelois:     { stars: 3, reason: '3 条免费线索选统计类，白嫖盘型证据' },
      severian:   { stars: 2, reason: '配合拍线索，但稳健流竞拍参与少' },
      fiona:      { stars: 2, reason: '抢拍流向，与稳健流冲突' },
      vivian:     { stars: 2, reason: '偷窃随机质量，期望正、方差大' },
      nicole:     { stars: 1, reason: '信息量中等，无盘型强钩子' }
    },
    greedy: {
      wanzhou:    { stars: 5, reason: '4星+ 个人线索 × VOI 选线索：强统计 maxBid≈16万 vs 固定 6千，贪心流核心' },
      pelois:     { stars: 5, reason: '3 条免费线索 = 3×VOI，信息买满' },
      severian:   { stars: 4, reason: '拍线索送 2 件完整信息，竞拍线索价值放大' },
      kafka:      { stars: 4, reason: '开局 Z 数定方向，线索竞拍有的放矢' },
      nangongyu:  { stars: 4, reason: '高盘品类早期可见，配合重仓决策' },
      ellen:      { stars: 3, reason: '收藏链路渐进，信息量高但节奏偏慢' },
      yeshunguang:{ stars: 3, reason: '3 品类渐知' },
      remiel:     { stars: 3, reason: 'R4 全品质兜底终拍' },
      vivian:     { stars: 3, reason: '多偷 2 条，信息贪心的补充' },
      fiona:      { stars: 2, reason: '多 1 条购买+抢拍送线索，可兼收' },
      miyabi:     { stars: 2, reason: '低盘信息为主，贪心流要的是高盘证据' },
      nicole:     { stars: 2, reason: '中等' }
    },
    rush: {
      fiona:      { stars: 5, reason: '唯一弥补抢拍信息劣势：R2~4 抢拍各送 2 条随机线索' },
      kafka:      { stars: 4, reason: '开局 Z 数：抢拍前唯一可靠的盘型证据' },
      nangongyu:  { stars: 4, reason: 'R1 珠宝/收藏轮廓：抢拍（R2 起）前最后一眼盘型' },
      remiel:     { stars: 3, reason: 'R4 抢拍（费用最低 10 万）+全品质，最稳的抢拍节奏' },
      miyabi:     { stars: 3, reason: 'R1 C 级全揭示即抢：低盘检测排除法' },
      pelois:     { stars: 2, reason: '免费线索与抢拍无冲突，白嫖' },
      wanzhou:    { stars: 2, reason: '4星+ 个人线索 R1 买一条再抢' },
      ellen:      { stars: 2, reason: 'R4 抢拍可蹭完整信息' },
      yeshunguang:{ stars: 2, reason: 'R1 一品类全揭示后抢' },
      vivian:     { stars: 2, reason: '偷窃与抢拍无协同' },
      severian:   { stars: 1, reason: '拍线索才有额外揭示，抢拍流不拍线索' },
      nicole:     { stars: 1, reason: '信息节奏偏慢' }
    }
  };

  // 对手修正（待验证）：对手选信息型角色 → 对手估值更准 → 我方赢者诅咒风险变化
  const OPPONENT_NOTE = {
    mechanism: '对手技能揭示的信息若为个人可见，则对手估值方差更小：高盘局对手更敢出价（我方更难折价赢）、低盘局对手更早弃拍（分红变少）',
    adjustment: '对手含 ≥2 个信息型角色（kafka/nangongyu/ellen/remiel/miyabi/yeshunguang）时，我方出价上限建议再降 5~10%（Terry×0.9~0.95）',
    status: '待验证——43 局结算无对手角色字段，无法实证；上式为机制推算'
  };

  const api = { STRATEGIES, AGENTS, MATRIX, OPPONENT_NOTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.AGENT_MATRIX = api;
})(typeof window !== 'undefined' ? window : globalThis);
