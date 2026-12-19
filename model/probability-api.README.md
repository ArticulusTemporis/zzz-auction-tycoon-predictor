# 概率分布接口（probability-api）· 纯算法层

输入一场对局已知道的信息 → 输出盒值概率分布（**目前仅富豪场**：起拍价 600,000，步长 500,000 → 600000 / 1100000 / 1600000 … 逐档给百分比）。

**定位**：只有算法（输入 JSON → 输出 JSON），没有任何 UI。
前端由别人写；或者 agent 读屏/读记录后自动填 `reveals`、`clues` 再调这个接口。

## 文件

| 文件 | 作用 |
|---|---|
| `probability-api.js` | 核心接口（UMD：Node `require` / 浏览器 `window.PROBABILITY_API`） |
| `probability-cli.js` | 命令行：JSON 输入 → JSON/文字表输出 |
| `probability-server.js` | 本地 HTTP：`POST /probability` |
| `probability-example.json` | 最小输入示例 |
| `probability-example-12clues.json` | 构造示例：12 条线索 + 叶瞬光 3 品类揭示 |
| `probability-example-real-game5.json` | 真实对局第 5 局（ff-0254）输入 |
| `test-probability-api.js` | 自测（14 项） |

## 用法

```js
const P = require('./probability-api.js');
const out = P.probability({
  venue: 'rich',                       // 目前仅支持 'rich'（富豪场）；传新贵/大众会报错
  reveals: [
    { name: '封存资料·黑水基地', x: 0, y: 0 },       // 完整信息（按名字查目录；x/y 可选）
    { q: 'S', c: '音像文件', w: 2, h: 2, x: 2, y: 0 }, // 品质/品类/轮廓已知
    { q: 'Z', partial: true, x: 5, y: 5 },            // 单格部分揭示（形状未知）
  ],
  clues: [
    { type: 'qualityValue', quality: 'S', value: 3860000 },
    { type: 'qualityCount', quality: 'Z', value: 2 },
    { type: 'categoryValue', category: '音像文件', value: 725200 },
    { type: 'categoryCount', category: '音像文件', value: 2 },
    { type: 'avg', cells: 2, avg: 144542.31 },       // 均价类 → 尾数推断同口径
    // v4 原始线索记录亦接受：{ catalogId:'stat-quality-value', params:{quality:'S', value:3860000} }
  ],
  unit: 500000,           // 可选：最小分度值 = 富豪场步长（默认 500000）
  sims: 20000,            // 蒙卡次数（默认 20000）
});
```

### 揭示状态：任意组合都行

棋盘上一件可以只揭示**一部分**，`reveals` 里每个对象按你已知的字段填即可（缺的就是未知）：

| 你看到的 | 写法 | 价值估计 |
|---|---|---|
| 完整信息（真图/名字） | `{name:'封存资料·黑水基地'}` | 精确价（查目录） |
| 品质 + 品类 + 轮廓 | `{q:'S', c:'音像文件', w:2, h:2}` | 目录分组均价 |
| **品质已知、轮廓未知**（金色格只亮品质色） | `{q:'Z', partial:true}` 或 `{q:'Z'}`（不给 w/h 即视为轮廓未知） | 按品质组均价 |
| 只有轮廓 | `{w:2, h:1}` | 按占格档均价 |
| 只有品类 | `{c:'日用服饰', partial:true}` | 按品类组均价 |
| 什么都没有（占位） | `{partial:true}` | 全局均价 |

可任意叠：品质+轮廓、品类+轮廓、品类+品质、…；完整信息优先。

### 没有 seed

每次调用内部自动随机采样（20,000 次）；不接收 `seed`、输出里也没有 seed。
20000 次下两次调用的均值差约 ±1%（想要更稳可把 `sims` 调大）。

## 返回

```jsonc
{
  "venue": "rich", "venueLabel": "富豪场",
  "unit": 500000, "startBid": 600000, "bidStep": 500000,
  "sims": 20000, "n": 20000,
  "mean": 5606866, "quantiles": { "P10": …, "P25": …, "P50": 4608950, … },
  "belowStart": 0.0481,            // 盒值 < 起拍价 的概率（不占可出价档）
  "bins": [
    { "value": 600000, "from": 600000, "to": 1100000, "count": 96,
      "prob": 0.0048, "pct": 0.48, "pctText": "0.48%", "cum": 0.0529 },
    { "value": 1100000, "from": 1100000, "to": 1600000, … },
    { "value": 1600000, … }
    // 首档 = 起拍价 600000；每档宽 500000；value = 档下界：P(value ≤ V < value+unit)
  ],
  "top": [ /* 只含概率>0的档 */ ],
  "revealed": { "ids":[4360066], "value":4000000, "cells":4, "count":1 },
  "board": { … },                    // ← 棋盘视图，见下
  "constraints": { … }, "avgClues": [ … ],
  "degenerateRate": 0.06
}
```

**分档规则**：以起拍价 600,000 为原点、每档 500,000 → **600000, 1100000, 1600000, 2100000 …**
（起拍价不是步长的整数倍）。起拍价以下的盒值概率记在 `belowStart`。`startBid`/`unit` 可传参覆盖。

## 棋盘视图（给前端 / agent 渲染用）

`probability()` 的输出里带 `board`；也可以单独调 `P.boardView(input)`。

```js
const v = P.boardView({ reveals: [
  { name: '封存资料·黑水基地', x: 0, y: 0 },
  { q: 'S', c: '音像文件', w: 2, h: 2, x: 2, y: 0 },
  { q: 'Z', partial: true, x: 5, y: 5 },
] });
```

返回：

```jsonc
{
  "cols": 12, "rows": 10,
  "count": 3, "covered": 9, "shapeCells": 8,
  "identified": 1,          // 完整信息件数
  "valueKnown": 4000000,    // 完整信息件的精确价值合计
  "items": [
    { "x":0, "y":0, "w":2, "h":2, "cells":4, "partial":false,
      "q":"Z", "c":"音像文件", "name":"封存资料·黑水基地", "identified":true,
      "value":4000000,        // 完整信息 → 精确价值（否则 null）
      "estValue":4000000,     // 半揭示 → 目录分组均价估计
      "state":"完整信息",      // 状态文字，如 '品质 Z' / '轮廓 2×1' / '品类 日用服饰' / '轮廓 2×2 · 品质 S · 品类 音像文件'
      "known": { "q":true, "c":true, "shape":true, "value":true } },
    …
  ],
  "byQuality":  { "S": {"count":1,"cells":4,"estValue":…}, … },
  "byCategory": { "音像文件": { … }, … },
  "ascii": "ZZSS........\nZZSS........\n…"    // 10 行 × 12 列文字棋盘（item 无 x/y 时为 null）
}
```

`ascii` 图例（揭示可以任意组合，所以分大小写）：

| 字符 | 含义 |
|---|---|
| `Z S A B C` | 品质已知 + 轮廓已知（该格所在件的品质） |
| `z s a b c` | **品质已知但轮廓未知**（金色格只亮品质色，不知占几格） |
| `#` | 轮廓已知、品质未知 |
| `+` | 只有品类已知（品质/轮廓未知） |
| `?` | 什么都不知的占位格 |
| `.` | 未揭示 |

单独渲染文字棋盘：`P.boardAscii(view)`。

## 120 格坐标模型（`board` 输入）

不想直接写 `{x,y,w,h}` 的件列表时，可以走「120 个坐标 → 填 itemId → 合并 → 加信息」这条线：

```js
const P = require('./probability-api.js');
const b = P.createBoard();          // { cols:12, rows:10, cells:[null ×120], items:{}, warnings:[] }
P.boardSetCell(b, 0, 0, 'A');       // 坐标 (x,y) 填 itemId（同一 id 的多格 = 同一件）
P.boardSetCell(b, 1, 0, 'A');
P.boardSetCell(b, 0, 1, 'A');
P.boardSetCell(b, 1, 1, 'A');
P.boardSetInfo(b, 'A', { q: 'S', c: '音像文件', outline: true });   // 逐步加信息：品质/品类/轮廓
P.boardSetInfo(b, 'A', { name: '封存资料·黑水基地' });              // 或直接给完整信息（自动查目录）
P.boardSetCell(b, 5, 5, 'B'); P.boardSetInfo(b, 'B', { q: 'Z' });   // 金色格：品质已知、轮廓未知
const merged = P.boardMerge(b);     // 把同 id 的格子合并成件
P.boardToReveals(b);                // → 可直接给 probability()/boardView() 的 reveals
P.probability({ venue: 'rich', board: b, clues: [...] });            // 或直接把棋盘当输入
P.probability({ venue: 'rich', board: b.cells, items: b.items });    // 120 数组 + items 也行
P.boardFromReveals([...]);          // 反向：老的 reveals → 棋盘（每件分配 id）
```

**`boardMerge` 的每件结果**：`{ id, x, y, w, h, cells:[idx], filled, full, shapeKnown, q, c, name }`
- `w/h` = 该 id 格子的包围盒（`items[id].w/h` 有给则用它）
- `full` = 格子是否恰好填满这个矩形
- `shapeKnown` = `outline:true` / 给了 `name` / 给了 `w,h` 之一
- `shapeKnown=false` → 转 reveal 时给 `partial:true`（金色格）
- `outline:true` 且格子填满 → 正常 `{x,y,w,h}`

**重复（duplicate）的处理**：
- 同一 id 出现在多个格子 → 合并成一件（正常）
- 一个格子被另一个 id 再次占用 → 视为同一件的重复揭示：两个 id 合并（信息取并集），并往 `board.warnings` 记一条
- 同 id 的格子有缺角（不构成矩形）→ 仍按包围盒合并，`full=false`；只有 `outline:true` 才当形状用

## records 平铺格式（Owner + 四段字段）

一行 = 一个坐标格（棋盘段 + 信息段）；线索类数值写在「没有 Owner」的行（价格段 / 线索段）。

```json
[
  { "Locationx": 1, "Locationy": 1, "Owner": "aa", "ShapeKnown": true,
    "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": 2, "Locationy": 1, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": 1, "Locationy": 2, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": 2, "Locationy": 2, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": 3, "Locationy": 1, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": 3, "Locationy": 2, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" },
  { "Locationx": "", "Locationy": "", "Owner": "", "ShapeKnown": false, "Quality": "", "Category": "收藏纪念", "Name": "",
    "Averageprice": 200000, "Totalprice": "", "Everycellprice": "",
    "Totalquantity": "", "Totalcell": "", "Highestquality": "", "Highestcell": "", "Conditioncell": "" }
]
```

```js
P.probability({ venue: 'rich', records: [...] });
P.boardView({ records: [...] });
P.fromRecords(records) → { board, clues, warnings }
```

**字段映射（四段）**

| 段 | 字段 | 含义 | 去向 |
|---|---|---|---|
| 棋盘段 | `Locationx` / `Locationy` | 坐标 (x,y) | 填 12×10 格子 |
| 棋盘段 | `Owner` | 物品 ID | 同 Owner 的多行 = 同一件 → 合并 bbox（`Id` 仍作别名） |
| 棋盘段 | `ShapeKnown` | 是否有明确轮廓 | True → 形状按格子 bbox；False → partial（金色格） |
| 信息段 | `Quality` | 品质 C/B/A/S/Z | `q`（空 = 未知） |
| 信息段 | `Category` | 品类 | `c`（必须目录 6 类之一） |
| 信息段 | `Name` | 物品名字 | 命中目录 → 自动补 q/c/w/h/价（完整信息） |
| 价格段 | `Averageprice` | 条件下平均每件价格 | → avg 线索（带 Quality 或 Category 条件） |
| 价格段 | `Totalprice` | 条件下总价格 | → categoryValue / qualityValue |
| 价格段 | `Everycellprice` | 条件下每件每格均价 | 无 Quality/Category 时 → perCell；分组版未接入（warning） |
| 线索段 | `Totalquantity` | 条件下总数量 | → categoryCount / qualityCount |
| 线索段 | `Totalcell` | 条件下总占格 | **模型未接入** → warning |
| 线索段 | `Highestquality` | **布尔**：这件是否最高品质 | Owner 行填 true + 该件 Quality → 更高品质件数=0（如 Quality A → Z=0、S=0，进 qualityCount 约束） |
| 线索段 | `Highestcell` | **布尔**：这件是否最多占格 | Owner 行填 true → 记标记；模型未接入 → warning |
| 线索段 | `Conditioncell` | 格子的条件（如 2 = 占格恰好 2 格） | → avg 线索的 `cells` 条件 |

- `Highestquality` / `Highestcell` 是**布尔标记**（写在 Owner 行：「这件是最高品质 / 最多占格」）
- 写在无 Owner 的行时 = 条件（「最高品质那件的统计」「最多占格那件的统计」）→ 目前只记录 + warning
- 无 Owner 的行 = 聚合线索行（条件从 `Quality` / `Category` / `Conditioncell` 里给一个 + 上表数值字段）
- 条件优先级：`Conditioncell` > `Category` > `Quality`（同 avgClueWeight 的取值顺序）；同时给多个 → 只取优先级高的那个 + warning
- 只有 `Conditioncell`（无 Quality/Category）的行也能单独成线索，如 `{Conditioncell:2, Averageprice:144542.31}` → `avg {cells:2}`
- 只有 `Everycellprice` 的行（无任何条件）→ `perCell` 每格均价
- 同 Owner 的 `Quality`/`Category` 各行不一致 → 后者覆盖；`ShapeKnown:true` 但格子没填满矩形 → `full=false` + warning
- 目录 6 类：工业物资 / 音像文件 / 日用服饰 / 战术装备 / 珠宝饰品 / 收藏纪念（其它名字 → warning）

## 命令行 / HTTP

```bash
node probability-cli.js probability-example-real-game5.json            # JSON
node probability-cli.js probability-example-real-game5.json --table    # 文字表
node probability-server.js 8787    # POST /probability  body=input JSON
# body 加 "brief":true → 只回 {venue,unit,mean,quantiles,top}；"table":true → text/plain
```

## 查询辅助

```js
P.probAt(out, 600000)      // 600000 所在档的概率
P.cdf(out, 600000)         // P(V < 600000)
P.probAtLeast(out, 600000) // P(V ≥ 600000)
P.formatTable(out)         // 文字表
```

## 目前范围：只做富豪场

| 场次 | `unit`（=步长） | 起拍价 `startBid` |
|---|---|---|
| 富豪场 rich | 500,000 | 600,000 |

- 数值校准只有富豪场 43 局结算 + Emerson 配置（`final_min_bid=600000`、`bid_steps=[-500000,500000,2000000]`）
- 新贵/大众：调用会抛错（`当前只支持富豪场`），等有校准数据再启用

## 输入兼容性 / 已知缺口

- `clues` 两种写法都收：简化 `{type:'qualityValue'|'qualityCount'|'categoryValue'|'categoryCount'|'avg'}`；或 v4 原始 `{catalogId:'stat-…', params}`（9 个 stat-* id）
- 29 种线索里目前只有 9 种数值类能进模型：
  - **未支持**：`stat-quality-cells`（品质总占格，如「所有S级藏品的总占格数为32格」）· 3 种单件极值查询（`query-*`）· 13 种揭示类 `dir-*`/`rand-*`（要自己把揭示结果写进 `reveals`）· `steal` / `precious-candidates`（无数值）
  - **不收自然语言**：线索要结构化 JSON
  - **不认识的线索静默忽略**（不报错）
- `reveals` 可带 `x,y`（用于棋盘视图）；不带也能估值（只是 `ascii` 为 null）
- `name` 按目录查（11 组同名取第一条）

## 算法

直接调用 `valuation.js` 的 `simulate`：品质先验 → 价值盘混合（低66/中12/高22）→ 盒结构（退化盒 + 三角分布占格目标）→ 线索硬约束（件数/组总价精确替换）→ 均价类似然重采样 → 样本按 `unit` 分箱求频率。
`reveals` 的半揭示件、`clues` 的扣减规则与界面 `deriveModel()` 完全一致。
