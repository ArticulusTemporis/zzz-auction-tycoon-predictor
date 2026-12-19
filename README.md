# 绝区零 · 拍卖大亨预测器（富豪场盒值概率 · 纯算法）

《绝区零》3.4「迷宫诡域：拍卖大亨」的 **富豪场** 盒值概率估算算法库（Node.js / 浏览器 UMD）。
输入棋盘上已知的信息（格子、物品揭示、线索），输出盒内总价值的概率分布。

> 非官方工具，与 miHoYo 无关；仅作个人学习 / 游戏辅助研究用途。

## 这是什么

- **纯算法，无界面**：入口是 `model/probability-api.js`
- **只支持富豪场**（rich：起拍 600,000 / 步长 500,000；目前只有富豪场的校准数据）
- 蒙特卡洛（默认 20,000 次）统计估算，**不是保证**；每次调用随机采样，结果约 ±1% 波动

## 快速开始

```js
const P = require('./model/probability-api.js');

const out = P.probability({
  venue: 'rich',
  records: [ /* 见 examples/ 与 model/AGENT-GUIDE.md */ ],
});
console.log(out.mean, out.quantiles.P50, out.bins.slice(0, 5));
```

## 能算什么

| 输出 | 字段 |
|---|---|
| 盒值逐档概率（500,000 一档，600,000 起） | `out.bins` / `out.top` |
| 分位 / 均值 / 起拍价以下概率 | `out.quantiles` / `out.mean` / `out.belowStart` |
| 盘型后验 | `out.platePosterior`（low / mid / high） |
| 退化盒概率 | `out.degenerateRate` |
| 出价线 | `out.bids.h1_recommended`(0.88×P50) / `h2_stoploss`(0.92×P25) / `terry` |
| 剩余未知件的品质构成 | `P.outcomeDistribution(...)` |
| 棋盘视图 / 文字棋盘 | `P.boardView(...)` / `P.boardAscii(...)` |

文档：`model/probability-api.README.md`（人读）· `model/AGENT-GUIDE.md`（**智能体调用指南**）· `model/概率输出清单.md`

## 仓库结构

```
catalog-trimmed.json        355 件物品目录（i/n/c/q/p/w/h）
examples/                   输入示例（含一局真实对局 ff-0254 的 records）
model/
  probability-api.js        ★ 主接口：probability / outcomeDistribution / boardView …
  valuation.js              整箱估值：品质先验 / 价值盘混合 / 盒结构 / 约束替换 / 蒙卡
  clue-economy.js           线索 VOI（信息价值）
  decision-value.js         决策要素统一量化（voi / mask / synergy / grab）
  avg-reverse.js            均价线索尾数推断（精确枚举）
  agent-matrix.js           12 位代理人技能 → 盘型/收益增益
  clue-catalog.js           28 条线索目录
  probability-cli.js        命令行：输入 JSON → 输出 JSON / 文字表
  probability-server.js     本地 HTTP：POST /probability
  test-probability-api.js   自测（45 项）
  *.md                      文档
```

## 数据与校准

- `catalog-trimmed.json`：355 件物品目录
- 直播公开录像的 43 局富豪场结算 → 对手成交价分层、25% 溢价分成（官方规则）等
- 品质先验 / 盘型权重 / 场次系数等见下

## 致谢

特别感谢两位作者的开源工作（本项目大量借鉴了其数据与建模思路）：

- **SangonomiyaSomi** — [ZZZGG](https://github.com/SangonomiyaSomi/ZZZGG)：84 局统计数据、场次系数 K（1.07~1.13）、mode factor、低/中/高三盘权重与品质先验
- **kinggod899** — [zzz-auction-predictor](https://github.com/kinggod899/zzz-auction-predictor)：富豪场品质先验（705 件）、355 件藏品表、12 位代理人技能表

另外还参考了：

- **traveling-entropy** — [bidding-guestimate](https://github.com/traveling-entropy/bidding-guestimate)（MIT）：棋盘交互原型与真实物品图标（本仓库只含算法，未含图标）
- **Terry1238832** — zzz-auction-bot：规则手册 / 图鉴 / Terry 阈值出价线
- **MatthewHA233** — zzz-auction：参考估值机制、平均单价反推
- **Emerson** — 场次常量（起拍价、步长、抢拍费用）
- B 站直播公开录像（观察数据）

## 许可

MIT（见 LICENSE）。第三方数据与思路的版权归原作者。
