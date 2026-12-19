// probability-cli.js — 命令行：输入 JSON → 输出概率分布 JSON（或文字表）
// 用法:
//   node probability-cli.js input.json            → 输出 JSON
//   node probability-cli.js input.json --table    → 文字表（仅非零档）
//   echo '{"venue":"rich"}' | node probability-cli.js -   → stdin JSON
//   node probability-cli.js --venue rich --clues '[{"type":"qualityValue","quality":"S","value":3860000}]'
const fs = require('fs');
const P = require('./probability-api.js');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--table') out.table = true;
    else if (a === '--all') out.all = true;
    else if (a.startsWith('--')) { out[a.slice(2)] = argv[++i]; }
    else out._.push(a);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
let input;
try {
  if (args._.length) {
    const file = args._[0];
    const txt = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
    input = JSON.parse(txt.replace(/^\uFEFF/, ''));
  } else {
    input = {};
    if (args.venue) input.venue = args.venue;
    if (args.reveals) input.reveals = JSON.parse(args.reveals);
    if (args.clues) input.clues = JSON.parse(args.clues);
    if (args.unit) input.unit = +args.unit;
    if (args.sims) input.sims = +args.sims;
    if (args.seed) input.seed = +args.seed;
  }
} catch (e) { console.error('输入解析失败: ' + e.message); process.exit(1); }

try {
  const out = P.probability(input);
  if (args.table) console.log(P.formatTable(out, { all: args.all }));
  else console.log(JSON.stringify(out, null, 1));
} catch (e) { console.error('计算失败: ' + e.message); process.exit(1); }
