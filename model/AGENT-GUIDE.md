# AGENT-GUIDE — 拍卖大亨概率接口 · 智能体调用指南

> 给 **agent / 自动化脚本** 的调用说明。人读的文档见 `probability-api.README.md`。
> 接口文件：`research/model/probability-api.js`（Node `require` 或浏览器 `window.PROBABILITY_API`）。
> 目前只支持 **富豪场（rich）**。金额单位一律是「元」的整数。

## TL;DR — 三步

1. 把对局里已知的信息整理成 **records 数组**（见 §2）。
2. `const out = P.probability({ venue:'rich', records })` → 盒值概率分布 / 分位 / 盘型后验 / 出价线。
3. 需要「剩余未知件可能是什么组合」→ `P.outcomeDistribution({ venue:'rich', records })`。

```js
const P = require('./research/model/probability-api.js');
const out = P.probability({ venue: 'rich', records });
const od  = P.outcomeDistribution({ venue: 'rich', records });
```

**不要做**：不要自己编造/平滑数字；查不到信息就留空省略字段；不要传 `seed`（不存在这个参数）。

---

## 1. 入口函数

| 函数 | 用途 | 返回 |
|---|---|---|
| `probability(input)` | 盒值概率分布 + 分位 + 盘型后验 + 出价线 + 棋盘视图 | `out`（§4） |
| `outcomeDistribution(input, {sims})` | 剩余未知件的**品质构成**概率（`ZAA` vs `ZZA` …） | `{patterns[], meanCount, sims}` |
| `boardView(input)` | 只取棋盘视图（`items`/`ascii`/`byQuality`） | `board` |
| `fromRecords(records)` | records → `{board, clues, warnings}`（调试用） | — |
| `probAt(out,p)` / `cdf(out,p)` / `probAtLeast(out,p)` | p 所在档概率 / P(V<p) / P(V≥p) | number |
| `formatTable(out)` | 文本表 | string |

**input 通用字段**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `venue` | string | 否（默认 `'rich'`） | 现只认 `rich`/`富豪场`/`高端场`；其它场次会抛错 |
| `records` | object[] | 二选一 | 平铺记录（推荐，§2） |
| `reveals` | object[] | 二选一 | 简化件列表：`{name}` / `{q,c,w,h}` / `{q,partial:true}` / `{q,c,w,h,x,y}` |
| `board` | object 或 120 数组 | 二选一 | `createBoard()` 出来的对象，或 120 格 `cells` + `items` |
| `clues` | object[] | 否（可与 records 同用） | `{type:'qualityValue'\|'qualityCount'\|'categoryValue'\|'categoryCount', ...}` 或 `{type:'avg', cells\|category\|quality\|perCell\|total, avg}`；也接受 v4 的 `{catalogId, params}` |
| `unit` | number | 否 | 分度值，默认 500000 |
| `startBid` | number | 否 | 起拍价，默认 600000 |
| `sims` | number | 否 | 蒙卡次数，默认 20000（小样本会抖，建议 ≥20000） |

> 传了 `records` 就不用再传 `reveals/clues`（records 会内部转成 board + clues）。
> `probability()` 调用之间互相独立、无状态；每次随机采样（没有 seed 参数）。

---

## 2. records 数组（主输入）

一条 record = 一个棋盘格（棋盘段+信息段），或一条统计线索（无 Owner，价格段/线索段）。
空字段可以不写。

### 2.1 棋盘 / 信息（有 `Owner` 的行）

| 字段 | 类型 | 说明 |
|---|---|---|
| `Locationx` | int 0–11 | x 坐标（列） |
| `Locationy` | int 0–9 | y 坐标（行） |
| `Owner` | string | 物品 id。**同一个 Owner 的多行 = 同一件**（按格子合并出形状） |
| `ShapeKnown` | bool | 轮廓是否已明确。true → 该 Owner 的格子 bbox = 形状；false → 形状未知（「金色格」） |
| `Quality` | string | `C`/`B`/`A`/`S`/`Z`，空=未知 |
| `Category` | string | 必须是目录 6 类之一：`工业物资` `音像文件` `日用服饰` `战术装备` `珠宝饰品` `收藏纪念` |
| `Name` | string | 完整信息（物品名）。命中目录 → 自动补品质/品类/占格/价值；空=未知 |
| `Highestquality` | bool | 这件**是不是**箱内最高品质的件（放 Owner 行） |
| `Highestcell` | bool | 这件**是不是**最多占格的件（放 Owner 行） |

写法示例（一件 2×2 的 S 级 收藏纪念，轮廓已知 → 4 行同一 Owner）：

```json
{ "Locationx": 1, "Locationy": 1, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" }
{ "Locationx": 2, "Locationy": 1, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" }
{ "Locationx": 1, "Locationy": 2, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" }
{ "Locationx": 2, "Locationy": 2, "Owner": "aa", "ShapeKnown": true, "Quality": "S", "Category": "收藏纪念", "Name": "" }
```

- **字段重复无妨**：同一 Owner 只需任意一行给 Quality/Category/Name/ShapeKnown（后写的覆盖先写的）。
- **轮廓未知（金色格）**：`ShapeKnown:false`，一行一格（该件只占 1 格占位）；不要填 w/h（没有这个字段）。
- **Owner 是任意字符串**（`"t17"`、`"aa"`、数字都行）。

### 2.2 统计线索（没有 `Owner` 的行）

条件三选一 + 数值字段：

| 条件字段 | 含义 | 例 |
|---|---|---|
| `Quality` | 某品质 | `"Quality":"S"` |
| `Category` | 某品类 | `"Category":"战术装备"` |
| `Conditioncell` | 占格条件（数字） | `"Conditioncell":2` |

| 数值字段 | 含义 | 进入模型？ |
|---|---|---|
| `Averageprice` | 条件下**平均每件**价格 | ✅ → avg 线索 |
| `Totalprice` | 条件下总价 | ✅ → 总价约束（按 Category 或 Quality） |
| `Totalquantity` | 条件下总件数 | ✅ → 件数约束 |
| `Everycellprice` | 条件下每件每格均价 | ✅ 仅**无条件**时（perCell）；有条件 → warning |
| `Totalcell` | 条件下总占格 | ⚠️ 记录，模型未接入 |
| `Highestquality` | **布尔**：条件是「最高品质那件」 | ⚠️ 仅记录 + warning |
| `Highestcell` | **布尔**：条件是「最多占格那件」 | ⚠️ 仅记录 + warning |

示例（无 Owner）：

```json
{ "Conditioncell": 2, "Averageprice": 144542.31 }
{ "Category": "战术装备", "Averageprice": 141500 }
{ "Quality": "S", "Totalprice": 3860000 }
{ "Quality": "Z", "Totalquantity": 2 }
{ "Everycellprice": 106867.35 }
{ "Quality": "S", "Totalcell": 32 }
{ "Highestquality": true, "Totalprice": 1200000 }
```

### 2.3 线索原文 → 字段 速查（29 种线索全表）

| 线索原文 | records 写法 |
|---|---|
| 所有X级藏品的总价值为V | `{Quality:"X", Totalprice:V}` |
| 所有X级藏品的总数量为N | `{Quality:"X", Totalquantity:N}` |
| 所有X级藏品的总占格数为N | `{Quality:"X", Totalcell:N}`（⚠️ 模型未接） |
| 所有X级藏品的平均单件价值为V | `{Quality:"X", Averageprice:V}` |
| 所有占格恰好为N格的藏品平均单价/单件价值为V | `{Conditioncell:N, Averageprice:V}` |
| XX类藏品的总数量/总价值/平均单件价值 | `{Category:"XX", Totalquantity/Totalprice/Averageprice: …}` |
| 所有藏品占格每格的均价为V | `{Everycellprice:V}`（无条件行） |
| 已揭示XX类下全部藏品的品质与品类信息 | 该品类**每一件**填 Owner + Quality + Category + ShapeKnown |
| 已揭示XX类下藏品的完整信息 | 该品类每件填 Name |
| 显示XX类藏品的轮廓 / 显示所有C级藏品的轮廓 | 对应件逐件填 Owner + 格子 + ShapeKnown:true（+ 已知的 Quality/Category） |
| 随机显示N件藏品的（品质/品类/轮廓/完整信息/三合一） | 那 N 件逐件填 Owner 行（品质/品类/形状/Name 按揭示的填） |
| 随机1件最高品质藏品的占格数为X格 | 该件 `Highestquality:true` + `ShapeKnown:true` + 它的格子；或 `{Highestquality:true, Totalcell:X}`（⚠️ 聚合式未接） |
| 随机1件最高品质藏品的价值为V | `{Highestquality:true, Totalprice:V}`（⚠️ 未接） |
| 随机1件占格最多藏品的价值为V | `{Highestcell:true, Totalprice:V}`（⚠️ 未接） |
| 随机获得1名其他玩家的1条线索结果（偷窃） | 不用记；把被复制的线索按对应行写就行 |
| 珍贵线索候选列表 + 所有藏品平均价值 | 忽略（与盒内无关的固定目录） |

**规则提醒**
- `Quality` 空字符串 = 未知（不要写 `"?"`）；`Quality` 只能是 C/B/A/S/Z。
- `Category` 必须是上面 6 个之一 → 否则 `warnings` 报「未知品类…」，该线索失效。
- `Highestquality:true` + 该件 `Quality` 已知 → 自动推出「更高品质件数=0」（Quality=A → Z=0、S=0）。
- 无条件的 `Everycellprice` 行可以单独存在（不带 Quality/Category/Conditioncell）。

---

## 3. 最小示例

```js
const P = require('./probability-api.js');
const records = [
  // 一件 2×2 S 级 收藏纪念
  { Locationx: 0, Locationy: 0, Owner: 'a', ShapeKnown: true, Quality: 'S', Category: '收藏纪念', Name: '' },
  { Locationx: 1, Locationy: 0, Owner: 'a', ShapeKnown: true, Quality: 'S', Category: '收藏纪念', Name: '' },
  { Locationx: 0, Locationy: 1, Owner: 'a', ShapeKnown: true, Quality: 'S', Category: '收藏纪念', Name: '' },
  { Locationx: 1, Locationy: 1, Owner: 'a', ShapeKnown: true, Quality: 'S', Category: '收藏纪念', Name: '' },
  // 线索
  { Conditioncell: 2, Averageprice: 144542.31 },
  { Quality: 'S', Totalprice: 3860000 },
];
const out = P.probability({ venue: 'rich', records });
console.log(out.mean, out.quantiles.P50, out.bins.find(b => b.value === 5100000).pctText);
const od = P.outcomeDistribution({ venue: 'rich', records });
console.log(od.patterns.slice(0, 5));
```

> 真实对局样例：`probability-example-real-game5.records.json`（第 5 局 ff-0254，61 行）。
> 构造样例：`probability-example-12clues.json`、`probability-example.json`。

---

## 4. `probability(input)` 返回（`out`）

```jsonc
{
  "venue": "rich", "venueLabel": "富豪场",
  "unit": 500000, "bidStep": 500000, "startBid": 600000,
  "sims": 20000, "n": 20000,

  "mean": 5593988,
  "quantiles": { "P10":…, "P25":…, "P30":…, "P50":4605925, "P60":…, "P70":…, "P75":…, "P80":…, "P90":… },
  "quantilesBins": { "P50": 4600000, … },        // 分位落在哪一档（档下界）
  "bins": [ { "value":600000, "from":600000, "to":1100000, "count":96,
              "prob":0.0048, "pct":0.48, "pctText":"0.48%", "cum":0.0529 }, … ],
  "top": [ … ],                                   // 只含 prob>0 的档
  "belowStart": 0.0481, "belowStartPct": 4.81,     // P(盒值 < 起拍价)
  "degenerateRate": 0.06,                         // P(小盒 N≤4)
  "platePosterior": { "low":0.657, "mid":0.126, "high":0.217 },   // 盘型后验（和=1）
  "bids": { "h1_recommended":4100000, "h2_stoploss":3000000, "terry":5309642.22 },

  "revealed": { "ids":[…], "value":4000000, "cells":4, "count":1 },
  "board": { "cols":12, "rows":10, "items":[…], "count":N, "covered":…, "shapeCells":…,
             "identified":…, "valueKnown":…, "byQuality":{…}, "byCategory":{…}, "ascii":"…" },
  "constraints": { "qualityValue":{…}, "qualityCount":{…}, … },   // 实际喂进模型的约束
  "avgClues": [ … ],
  "warnings": [ "Totalcell（总占格）模型未接入，已记录未用" ]
}
```

**读法**
- `bins[].value` = 档下界；该档 = `P(value ≤ V < value+unit)`。档从起拍价 600,000 起、每档 500,000（600000, 1100000, 1600000 …）。
- `pct` 是**百分数数值**（0.48 表示 0.48%）；`prob` 是 0–1 的概率。
- `cum` = P(V < to)（累计到该档上界）。
- 先看 `warnings`：有 warning 说明有信息被忽略（模型不支持的字段），不要当成已采用。
- `top` 是去掉 0 概率档的 `bins`。

### `outcomeDistribution(input)` 返回

```jsonc
{ "venue":"rich", "venueLabel":"富豪场", "sims":20000, "meanCount":10.7,
  "patterns":[ { "pattern":"ZZSSSSABBBC", "n":11, "q":{"Z":2,"S":4,"A":1,"B":3,"C":1},
                 "prob":0.1441, "pct":14.41, "pctText":"14.41%" }, … ] }
```
- `pattern` = 剩余未揭示件的品质多重集（按 Z>S>A>B>C）；`q` = 各品质件数；按 `prob` 降序。
- 想算 P(Z 件数=k)：对 `patterns` 里 `p.q.Z||0 === k` 的 `prob` 求和。

---

## 5. 其它可用接口（棋盘模型，按需）

```js
const b = P.createBoard();                 // {cols:12, rows:10, cells:[null×120], items:{}, warnings:[]}
P.boardSetCell(b, x, y, 'aa');             // 给坐标填 itemId（同 id 多格=同一件）
P.boardSetCells(b, [0,1,12,13], 'aa');     // 批量（索引或 [x,y] 数组）
P.boardSetInfo(b, 'aa', { q:'S', c:'收藏纪念', outline:true });   // outline=true → 轮廓已知
P.boardSetInfo(b, 'aa', { name:'封存资料·黑水基地' });              // 完整信息（自动查目录）
P.boardMerge(b);                            // → { items:[{id,x,y,w,h,cells,full,shapeKnown,q,c,name,…}], warnings }
P.boardToReveals(b);                        // → reveals（喂给 probability）
P.boardFromReveals(reveals);                // → board
P.boardView({ records });                   // 同 probability 的 board 字段
P.boardAscii(view);                         // 10×12 文字棋盘（view.ascii 同）
```

`ascii` 图例：`Z S A B C` 品质+轮廓已知 · `z s a b c` 品质已知轮廓未知（金色格）· `#` 轮廓已知品质未知 · `+` 仅品类已知 · `?` 未知占位 · `.` 未揭示。

### records → board（`P.fromRecords(records)`）

返回 `{ board, clues, warnings }`；`clues` 是转换后的内部线索对象（可喂 `probability({clues})`）。
同 `Owner` 多行合并成一件；一个格子被别的 Owner 占用 → 两个 Owner 合并（信息取并集）+ warning。
`ShapeKnown:true` 但格子没填满矩形 → `full=false` + warning。

---

## 6. 避坑清单（必须看）

1. **只支持富豪场**；`venue` 传 `newrich`/`common` 会抛错。
2. **不要传 seed**——没有这个参数；每次调用随机采样，两次结果有 ~1% 均值波动（`sims` 调大更稳）。
3. **`Quality` 只能用 C/B/A/S/Z 或留空**；填 `"?"` 会被当未知并可能产生怪结果。
4. **`Category` 只用 6 类官方名**，写错会 warning 且线索失效。
5. **金额是元**，整数；均价可带小数。
6. **`Locationx` ∈ 0..11（列），`Locationy` ∈ 0..9（行）**，不越界。
7. **同一 Owner 的多行必须拼出矩形**，否则 `ShapeKnown:true` 时 full=false。
8. **`Highestquality` / `Highestcell` 是布尔**（true/false，不是数值）。
9. 看 `out.warnings`：`Totalcell`、`Highestcell`、`Everycellprice` 带条件、`Highestquality/Highestcell` 条件下的统计、双条件 → **未接入模型**。
10. `outcomeDistribution` 给的是「剩余未知件」的品质构成，**不是位置**——模拟里没有摆放模型。

---

## 7. 常见任务配方

**A. 只要盒值分布**
```js
const out = P.probability({ venue:'rich', records });
out.bins.filter(b => b.prob > 0.01).forEach(b => console.log(b.value, b.pctText));
```
**B. 某价位值不值**：`P.probAtLeast(out, 5100000)` → 「盒值 ≥510 万的概率」。
**C. 还剩几件、可能是什么品质**：`P.outcomeDistribution({venue:'rich',records}).patterns.slice(0,10)`
**D. 盘型判断**：`out.platePosterior.high` → 高盘概率。
**E. 出价参考**：`out.bids.h1_recommended`（0.88×P50）· `out.bids.h2_stoploss`（0.92×P25）· `out.bids.terry`。
**F. 调试输入**：`P.fromRecords(records)` 看 `clues`/`warnings` 是否符合预期，再看 `out.constraints`。
