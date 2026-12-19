// probability-server.js — 本地 HTTP 接口
//   node probability-server.js [port]        （默认 8787）
//   POST /probability  body: {"venue":"rich","reveals":[...],"clues":[...],"unit":50000}
//        → 200 application/json  {venue, unit, bins:[{value,pct,...}], ...}
//   GET  /health → {ok:true}
//   body 可带 "table":true 时返回文字表（text/plain）；"brief":true 时只回 {venue,unit,mean,quantiles,top}
const http = require('http');
const P = require('./probability-api.js');
const port = +(process.argv[2] || process.env.PORT || 8787);

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
  if (req.method === 'POST' && req.url === '/probability') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const input = JSON.parse(body || '{}');
        const wantTable = input.table; const brief = input.brief;
        let out = P.probability(input);
        if (wantTable) { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(P.formatTable(out, { all: input.all })); }
        if (brief) out = { venue: out.venue, venueLabel: out.venueLabel, unit: out.unit, mean: out.mean, quantiles: out.quantiles, top: out.top };
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}');
});
server.listen(port, '127.0.0.1', () => console.log('probability-api listening on http://127.0.0.1:' + port + '  POST /probability'));
