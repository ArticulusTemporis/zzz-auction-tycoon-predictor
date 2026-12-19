// test-probability-api.js — 概率分布接口自测
// node research/model/test-probability-api.js
const P = require('./probability-api.js');

function check(name, cond, extra) { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!cond) process.exitCode = 1; }

const t0 = Date.now();
const out = P.probability({ venue: 'rich' });
const ms = Date.now() - t0;
console.log('rich empty: sims', out.sims, 'ms', ms, 'bins', out.bins.length, 'mean', Math.round(out.mean), 'P50', Math.round(out.quantiles.P50));
check('概率和为 1', Math.abs(out.bins.reduce((s, b) => s + b.prob, 0) + out.belowStart - 1) < 1e-3, 'sum=' + (out.bins.reduce((s, b) => s + b.prob, 0) + out.belowStart).toFixed(4));
check('分度值 500000 且以起拍价为原点', out.unit === 500000 && out.bins.every((b, i) => i === 0 || b.value - out.bins[i - 1].value === 500000));
check('bins 首档=起拍价 600000', out.bins[0].value === 600000 && out.startBid === 600000, 'first=' + out.bins[0].value + ' belowStart=' + (out.belowStart * 100).toFixed(2) + '%');
check('步长 500000：600000→1100000→1600000', out.bins[1].value === 1100000 && out.bins[2].value === 1600000);
check('不再暴露 seed', !('seed' in out) && !('seedAuto' in out));
console.log('sample bins:', out.top.slice(0, 5).map(b => b.value + ':' + b.pctText).join(' '));

// 有完整揭示
const out2 = P.probability({ venue: 'rich', reveals: [{ name: '封存资料·黑水基地' }], sims: 20000 });
console.log('named reveal: mean', Math.round(out2.mean), 'P50', Math.round(out2.quantiles.P50), 'revealed', JSON.stringify(out2.revealed));
check('完整揭示均值上升', out2.mean > out.mean + 1000000);

// 线索（每次随机采样；比较用大差值/约束）
const out3 = P.probability({ venue: 'rich', clues: [{ type: 'qualityValue', quality: 'S', value: 3860000 }], sims: 20000 });
console.log('clue S value 3.86M: mean', Math.round(out3.mean), 'P50', Math.round(out3.quantiles.P50));
check('线索改变分布', Math.abs(out3.mean - out.mean) > 500000);

// v4 原始线索记录 → 同一约束
const out4 = P.probability({ venue: 'rich', clues: [{ catalogId: 'stat-quality-value', params: { quality: 'S', value: 3860000 } }], sims: 20000 });
check('v4 线索记录 → 同约束', JSON.stringify(out4.constraints) === JSON.stringify(out3.constraints));
check('v4 线索记录 → 均值相近(<3%)', Math.abs(out4.mean - out3.mean) / out3.mean < 0.03, Math.round(out4.mean) + ' vs ' + Math.round(out3.mean));

// 目前只做富豪场：其他场次应被拒绝
let rejected = false;
try { P.probability({ venue: 'newrich', sims: 1000 }); } catch (e) { rejected = /富豪场/.test(e.message); }
check('新贵/大众暂不支持（只做富豪场）', rejected);

// 两次随机调用：结果应稳定接近（20000 sims 下均值差 <3%）
const a = P.probability({ venue: 'rich', sims: 20000 });
const b = P.probability({ venue: 'rich', sims: 20000 });
check('随机采样：两次均值差 <3%', Math.abs(a.mean - b.mean) / a.mean < 0.03, Math.round(a.mean) + ' vs ' + Math.round(b.mean));

// 查询辅助
const mid = out.bins[Math.floor(out.bins.length / 2)];
console.log('probAt', mid.from, P.probAt(out, mid.from), 'cdf', P.cdf(out, mid.from).toFixed(4), 'probAtLeast', P.probAtLeast(out, mid.from).toFixed(4));
console.log('\n' + P.formatTable(out).split('\n').slice(0, 12).join('\n'));

// ── 棋盘视图：揭示的任意组合 ──
// 完整信息 / 品质+品类+轮廓 / 品质已知·轮廓未知（金色格）/ 仅轮廓 / 仅品类
const bv = P.boardView({ reveals: [
  { name: '封存资料·黑水基地', x: 0, y: 0 },      // Z 2×2 完整信息 → 'ZZ'
  { q: 'S', c: '音像文件', w: 2, h: 2, x: 2, y: 0 }, // 'SS' at 2..3
  { q: 'Z', partial: true, x: 5, y: 5 },            // 金色格：品质已知、轮廓未知 → 'z'
  { w: 2, h: 1, x: 7, y: 3 },                       // 仅轮廓 → '##'
  { c: '日用服饰', partial: true, x: 0, y: 6 },     // 仅品类 → '+'
] });
check('boardView 5 件 · 识别 1 件 · 值 400万', bv.count === 5 && bv.identified === 1 && bv.valueKnown === 4000000, JSON.stringify({ count: bv.count, identified: bv.identified, valueKnown: bv.valueKnown, covered: bv.covered }));
check('ascii 10 行 × 12 列', !!bv.ascii && bv.ascii.split('\n').length === 10 && bv.ascii.split('\n').every(r => r.length === 12));
const rows = bv.ascii.split('\n');
check('金色格（品质已知轮廓未知）→ 小写 z', rows[5][5] === 'z');
check('仅轮廓 → #', rows[3][7] === '#' && rows[3][8] === '#');
check('仅品类 → +', rows[6][0] === '+');
console.log(bv.ascii);
const st = bv.items.map(i => i.state);
console.log('states:', JSON.stringify(st));
check('state 文字：品质已知/轮廓/品类/完整信息',
  st[0] === '完整信息' && /品质 S/.test(st[1]) && /品质 Z/.test(st[2]) && st[2].indexOf('轮廓') < 0 && /轮廓 2×1/.test(st[3]) && /品类 日用服饰/.test(st[4]));

const pref = P.probability({ venue: 'rich', sims: 2000 });
check('probability() 输出带 board', !!pref.board && Array.isArray(pref.board.items));

// ── 120 格坐标模型：填 itemId → 合并 → 加信息 ──
const bd = P.createBoard();
check('createBoard：120 格全 null', bd.cells.length === 120 && bd.cells.every(c => c === null));
P.boardSetCell(bd, 0, 0, 'A'); P.boardSetCell(bd, 1, 0, 'A'); P.boardSetCell(bd, 0, 1, 'A'); P.boardSetCell(bd, 1, 1, 'A');
P.boardSetInfo(bd, 'A', { q: 'S', c: '音像文件', outline: true });
P.boardSetCell(bd, 5, 5, 'B'); P.boardSetInfo(bd, 'B', { q: 'Z' });
let mm = P.boardMerge(bd);
const iA = mm.items.find(i => i.id === 'A'), iB = mm.items.find(i => i.id === 'B');
check('合并：同 id 4 格 → A 2×2 · full · shapeKnown', !!iA && iA.w === 2 && iA.h === 2 && iA.full && iA.shapeKnown && iA.x === 0 && iA.y === 0);
check('金色格：B 1 格 · shapeKnown=false', !!iB && iB.shapeKnown === false && iB.q === 'Z');
const rv = P.boardToReveals(bd);
check('boardToReveals：A→2×2 / B→partial', rv.length === 2 && rv[0].w === 2 && rv[0].h === 2 && rv[1].partial === true && rv[1].q === 'Z');
check('boardView(board) 的 ascii 与 reveals 一致（小写 z）', P.boardView({ board: bd }).ascii.split('\n')[5][5] === 'z');
const po = P.probability({ venue: 'rich', board: bd, sims: 3000 });
check('probability({board}) 可直接用', po.board.count === 2 && Number.isFinite(po.mean));
const po2 = P.probability({ venue: 'rich', board: bd.cells, items: bd.items, sims: 3000 });
check('probability({board: 120数组, items}) 也可用', po2.board.count === 2);

// 重复：同格再次填另一个 id → 合并成一个（信息取并集）
P.boardSetCell(bd, 5, 5, 'C'); P.boardSetInfo(bd, 'C', { c: '日用服饰' });
mm = P.boardMerge(bd);
const iC = mm.items.find(i => i.id === 'C');
check('重复格 → id 合并（B→C，信息并集 q=Z、c=日用服饰）+ warning', mm.count === 2 && mm.warnings.length === 1 && !!iC && iC.q === 'Z' && iC.c === '日用服饰');

// 反向：老 reveals → board
const b2 = P.boardFromReveals(P.boardToReveals(bd));
check('boardFromReveals 往返一致', JSON.stringify(P.boardToReveals(b2)) === JSON.stringify(P.boardToReveals(bd)));

// ── records 平铺格式（每格一行 + 无 Id 的聚合行）──
const rec = [];
for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [3, 2]]) rec.push({ Locationx: x, Locationy: y, Id: 'aa', Quality: 'S', Category: '收藏纪念', Name: '', ShapeKnown: true });
rec.push({ Locationx: '', Locationy: '', Id: '', Quality: '', Category: '收藏纪念', Name: '', ShapeKnown: false, Averageprice: 200000 });
const rr = P.fromRecords(rec);
const mm2 = P.boardMerge(rr.board);
check('records：6 格同 id → 3×2 形状已知', mm2.items.length === 1 && mm2.items[0].w === 3 && mm2.items[0].h === 2 && mm2.items[0].full && mm2.items[0].shapeKnown, JSON.stringify(mm2.items.map(i => i.w + 'x' + i.h)));
check('records：聚合行 → avg 线索', rr.clues.length === 1 && rr.clues[0].type === 'avg' && rr.clues[0].avg === 200000, JSON.stringify(rr.clues));
const po3 = P.probability({ venue: 'rich', records: rec, sims: 3000 });
check('probability({records}) 可用', po3.board.count === 1 && Number.isFinite(po3.mean));
check('records ascii 行1 = .SSS........', P.boardView({ records: rec }).ascii.split('\n')[1] === '.SSS........');
check('未知品类 → warning', P.fromRecords([{ Locationx: 1, Locationy: 1, Id: 'x', Quality: 'S', Category: '建筑材料', ShapeKnown: false }]).warnings.some(w => /未知品类/.test(w)));

// 修正后的字段：Owner（替代 Id）+ 线索段新字段
const rec2 = [];
for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [3, 2]]) rec2.push({ Locationx: x, Locationy: y, Owner: 'aa', ShapeKnown: true, Quality: 'S', Category: '收藏纪念', Name: '' });
rec2.push({ Owner: '', Locationx: '', Locationy: '', ShapeKnown: false, Quality: '', Category: '收藏纪念', Name: '', Averageprice: 200000, Totalcell: 20 });
const rr2 = P.fromRecords(rec2);
const mm3 = P.boardMerge(rr2.board);
check('Owner 字段：6 格 → 3×2', mm3.items.length === 1 && mm3.items[0].id === 'aa' && mm3.items[0].w === 3 && mm3.items[0].h === 2);
check('Totalcell → warnings', rr2.warnings.some(w => /Totalcell/.test(w)));
check('probability({records: Owner 格式})', Number.isFinite(P.probability({ venue: 'rich', records: rec2, sims: 2000 }).mean));

// Highestquality / Highestcell 是布尔标记（不是数值）
const recHQ = [
  { Locationx: 1, Locationy: 1, Owner: 'hq', ShapeKnown: false, Quality: 'A', Highestquality: true },
  { Owner: '', Quality: '', Category: '', Highestquality: true, Totalcell: 12 },
];
const rrh = P.fromRecords(recHQ);
check('Highestquality 标记(A) → Z/S 件数=0', rrh.clues.some(c => c.type === 'qualityCount' && c.quality === 'Z' && c.value === 0) && rrh.clues.some(c => c.type === 'qualityCount' && c.quality === 'S' && c.value === 0), JSON.stringify(rrh.clues));
check('Highestquality 条件下的统计 → warning', rrh.warnings.some(w => /Highestquality/.test(w)));
const oHQ = P.probability({ venue: 'rich', records: recHQ, sims: 3000 });
check('qualityCount=0 进约束（Z=0, S=0）', !!(oHQ.constraints.qualityCount && oHQ.constraints.qualityCount.Z === 0 && oHQ.constraints.qualityCount.S === 0), JSON.stringify(oHQ.constraints.qualityCount));
const recHC = [{ Locationx: 2, Locationy: 2, Owner: 'hc', ShapeKnown: true, Highestcell: true }];
check('Highestcell 标记 → warning（模型未接入）', P.fromRecords(recHC).warnings.some(w => /Highestcell/.test(w)));

// Conditioncell：占格条件（无 Quality/Category 也能成行）
const rr3 = P.fromRecords([{ Conditioncell: 2, Averageprice: 144542.31 }]);
check('Conditioncell → avg {cells:2, avg}', rr3.clues.length === 1 && rr3.clues[0].type === 'avg' && rr3.clues[0].cells === 2 && rr3.clues[0].avg === 144542.31, JSON.stringify(rr3.clues));
const rr4 = P.fromRecords([{ Category: '收藏纪念', Conditioncell: 2, Averageprice: 144542.31 }]);
check('Conditioncell + Category → 只按 Conditioncell', rr4.clues.length === 1 && rr4.clues[0].cells === 2 && !rr4.clues[0].category);
check('Everycellprice 无条件 → perCell', (function () { const x = P.fromRecords([{ Everycellprice: 106867.35 }]); return x.clues.length === 1 && x.clues[0].perCell === 106867.35; })());

// ── 剩余未知件：品质构成概率 ──
const od = P.outcomeDistribution({ venue: 'rich', clues: [{ type: 'qualityCount', quality: 'Z', value: 1 }], sims: 1500 });
check('outcomeDistribution 概率和=1', Math.abs(od.patterns.reduce((s, p) => s + p.prob, 0) - 1) < 1e-9);
check('outcomeDistribution: 每个 pattern 的 Z 计数≥1', od.patterns.every(p => (p.q.Z || 0) >= 1) && od.patterns.length > 1, od.patterns.slice(0, 3).map(p => p.pattern + ' ' + p.pctText).join(' | '));
const oo = P.probability({ venue: 'rich', sims: 2000 });
check('输出含 platePosterior 与 bids', !!oo.platePosterior && !!oo.bids && typeof oo.bids.terry === 'number');
