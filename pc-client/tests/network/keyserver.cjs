// Đường cấp khóa của server, dùng đúng lớp HeadscaleHttp đang chạy production. Quyền thuê đã có test riêng ở
// pc-server-nest/test, ở đây chỉ kiểm app gửi đủ phiên và mã lần thuê. Ghi mỗi khóa đã cấp thành một dòng vào KEYS_LOG.
const fs = require('node:fs');
const https = require('node:https');
const { HeadscaleHttp } = require('/server/dist/src/hosts/headscale-http.js');

const headscale = new HeadscaleHttp({ headscale: {
  loginServer: 'https://headscale.test:8443', clientApiKey: process.env.API_KEY, clientUserId: process.env.CLIENT_USER,
} });
https.createServer({ key: fs.readFileSync('/it/tls.key'), cert: fs.readFileSync('/it/tls.crt') }, async (request, response) => {
  const url = new URL(request.url, 'https://server.test');
  if (request.method !== 'POST' || url.pathname !== '/api/v1/pilot/hosts/pc-1/headscale-key') return response.writeHead(404).end();
  if (request.headers.authorization !== 'Bearer it-session' || !url.searchParams.get('attempt')) return response.writeHead(403).end();
  try {
    const key = await headscale.issue();
    fs.appendFileSync(process.env.KEYS_LOG, url.searchParams.get('attempt') + '\n');
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(key));
  } catch (error) {
    console.error('cấp khóa lỗi:', error);
    response.writeHead(502).end();
  }
}).listen(9443, '127.0.0.1');
