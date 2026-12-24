import { adminPaths } from './paths-admin';
import { clientPaths } from './paths-client';
import { operationsPaths } from './paths-operations';
import { webPaths } from './paths-web';
import { schemas } from './schemas';
import { Auth, choice, ref, Reply, Route, Routes, Schema, str } from './spec';

const pathParams: Record<string, Schema> = {
  agent: str('Mã agent của PC (agent_id)'),
  attempt: str('Mã lần kết nối'),
  discord: str('Discord user ID, chỉ gồm chữ số'),
  component: choice(['client', 'agent']),
  book: choice(['renter', 'owner'], 'renter: ví người thuê; owner: tiền nợ chủ máy'),
  id: str('Mã agent của PC (agent_id)'),
};

const securitySchemes = {
  webSession: {
    type: 'apiKey', in: 'cookie', name: '__Host-pc-web',
    description: 'Phiên đăng nhập web (8 giờ). Trình duyệt tự gửi khi bạn đã đăng nhập, không cần điền ở đây.',
  },
  apiToken: { type: 'http', scheme: 'bearer', description: '`API_TOKEN` của server, cho script và CLI.' },
  clientToken: { type: 'http', scheme: 'bearer', description: 'Token thiết bị do app tự sinh (64 ký tự hex), đăng ký bằng `POST /api/v1/clients/enroll`.' },
  renterToken: { type: 'http', scheme: 'bearer', description: 'Token đăng nhập Discord của app (64 ký tự hex), lấy từ `POST /api/v1/pilot/discord`.' },
  agentToken: { type: 'http', scheme: 'bearer', description: 'Token riêng của từng agent (64 ký tự hex, 24 giờ), lấy từ `POST /api/v1/agents/enroll`.' },
  sepaySignature: {
    type: 'apiKey', in: 'header', name: 'X-SePay-Signature',
    description: '`sha256=` + HMAC-SHA256 của `{X-SePay-Timestamp}.{body}` với khóa webhook. Lệch giờ quá 5 phút bị từ chối.',
  },
};

const tags = [
  { name: 'App: thiết bị và máy', description: 'App PC Cloud dùng token thiết bị.' },
  { name: 'App: thuê máy', description: 'App PC Cloud sau khi người thuê đăng nhập Discord.' },
  { name: 'Agent', description: 'pc-agent trên máy Windows. Kênh chính là WebSocket `/ws`, không mô tả được ở đây (xem `AGENTS.md` § Kiến trúc).' },
  { name: 'Nạp tiền', description: 'Trả 404 khi server tắt thanh toán.' },
  { name: 'Web: tài khoản' },
  { name: 'Web: người thuê' },
  { name: 'Web: chủ máy' },
  { name: 'Quản trị: người dùng và lượt thử' },
  { name: 'Quản trị: PC và phiên' },
  { name: 'Quản trị: tiền', description: 'Bút toán đã ghi vào sổ cái thì không sửa hay xóa được, chỉ bù bằng bút toán mới.' },
  { name: 'Quản trị: công cụ server' },
  { name: 'Script: vận hành', description: 'Gọi bằng `API_TOKEN`.' },
  { name: 'Công khai' },
];

// Lỗi chung của mỗi kiểu xác thực; route khai cùng mã thì mô tả của route thắng.
const authErrors: Record<Auth, Record<number, string>> = {
  none: {},
  apiToken: { 401: 'Thiếu hoặc sai API_TOKEN', 403: 'Cần HTTPS' },
  clientToken: { 401: 'Token thiết bị không hợp lệ', 403: 'Cần HTTPS' },
  renterToken: { 401: 'Chưa đăng nhập hoặc token hết hạn', 403: 'Cần HTTPS' },
  agentToken: { 401: 'Token agent không hợp lệ', 403: 'Cần HTTPS' },
  webSession: { 401: 'Chưa đăng nhập', 403: 'Sai vai trò, cần HTTPS, khác origin hoặc chưa đổi mật khẩu ban đầu' },
  sepaySignature: { 401: 'Sai chữ ký hoặc lệch giờ', 403: 'Cần HTTPS' },
};

export const routes: Routes = { ...clientPaths, ...webPaths, ...adminPaths, ...operationsPaths };

function content(reply: Reply) {
  const { description, type = 'application/json', schema } = reply;
  return { description, ...(schema ? { content: { [type]: { schema } } } : {}) };
}

function responses(route: Route, auths: Auth[]) {
  const text = (route.failure ?? 'text') === 'text';
  const result: Record<string, unknown> = {};
  if (route.ok) result[200] = content({ description: 'Thành công', schema: route.ok });
  // reply()/replyAsync() trả 503 khi use case ném lỗi lạ (failure() ở pilot-client.controller.ts).
  const errors = Object.assign(text ? { 503: 'Cơ sở dữ liệu không sẵn sàng' } : {}, ...auths.map((auth) => authErrors[auth]), route.errors);
  for (const [status, message] of Object.entries(errors)) {
    if (message === null) continue;
    result[status] = content({ description: String(message), ...(text ? { type: 'text/plain', schema: str() } : { schema: ref('JsonError') }) });
  }
  for (const [status, reply] of Object.entries(route.replies ?? {})) result[status] = content(reply);
  return result;
}

function parameters(route: Route, path: string) {
  const list = (location: string, params: Record<string, Schema> = {}) => Object.entries(params).map(([name, { required, ...schema }]) => ({
    name, in: location, required: location === 'path' || !!required, ...(schema.description ? { description: schema.description } : {}), schema,
  }));
  const names = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  return [
    ...list('path', Object.fromEntries(names.map((name) => [name, route.path?.[name] ?? pathParams[name]]))),
    ...list('query', route.query), ...list('header', route.headers),
  ];
}

export function buildOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [key, route] of Object.entries(routes)) {
    const [method, path] = key.split(' ');
    const auths = [route.auth].flat();
    const params = parameters(route, path);
    (paths[path] ??= {})[method.toLowerCase()] = {
      tags: [route.tag],
      summary: route.summary,
      ...(route.note ? { description: route.note } : {}),
      operationId: (method + path).replace(/[^A-Za-z0-9]+/g, '_').replace(/_$/, ''),
      security: auths.filter((auth) => auth !== 'none').map((auth) => ({ [auth]: [] })),
      ...(params.length ? { parameters: params } : {}),
      ...(route.body ? { requestBody: { required: true, content: { 'application/json': { schema: route.body } } } } : {}),
      responses: responses(route, auths),
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'PC Cloud API',
      version: '1',
      description: '**Đây là server thật.** Nút *Execute* gọi API bằng phiên quản trị đang đăng nhập của bạn, nên các lệnh ghi có tác dụng ngay.\n\n' +
        'Token điền ở *Authorize* mất khi tải lại trang.',
    },
    servers: [{ url: '/' }],
    tags,
    paths,
    components: { securitySchemes, schemas },
  };
}
