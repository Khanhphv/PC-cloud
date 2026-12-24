// Kiểu và hàm nhỏ để viết tài liệu API gọn (src/docs/paths-*.ts). openapi.ts đổi sang OpenAPI 3.1.

export type Schema = { [key: string]: unknown };

// Kiểu xác thực của một route, khớp với securitySchemes trong openapi.ts.
export type Auth = 'none' | 'apiToken' | 'clientToken' | 'renterToken' | 'agentToken' | 'webSession' | 'sepaySignature';

export interface Route {
  tag: string;
  summary: string;
  note?: string;
  // Nhiều kiểu: dùng kiểu nào cũng được.
  auth: Auth | Auth[];
  // Tham số trên đường dẫn: chỉ khai khi khác mô tả chung ở pathParams (openapi.ts).
  path?: Record<string, Schema>;
  query?: Record<string, Schema>;
  headers?: Record<string, Schema>;
  body?: Schema;
  // Schema của response 200 dạng JSON; replies cho mã hoặc kiểu nội dung khác.
  ok?: Schema;
  replies?: Record<number, Reply>;
  // null: bỏ lỗi mặc định của kiểu xác thực (authErrors) mà route này không trả.
  errors?: Record<number, string | null>;
  // Thân lỗi: 'text' là text/plain (reply/replyAsync), 'json' là HttpException của Nest.
  failure?: 'text' | 'json';
}

export interface Reply { description: string; type?: string; schema?: Schema }

// Khóa: "GET /api/v1/hosts/{id}/pair".
export type Routes = Record<string, Route>;

const typed = (type: string) => (description?: string, extra: Schema = {}): Schema => ({ type, ...(description ? { description } : {}), ...extra });

export const str = typed('string');
export const int = typed('integer');
export const num = typed('number');
export const bool = typed('boolean');
export const any = typed('object'); // object không cố định field

export const choice = (values: string[], description?: string): Schema => str(description, { enum: values });
export const list = (items: Schema, description?: string): Schema => ({ type: 'array', items, ...(description ? { description } : {}) });
export const nullable = (schema: Schema): Schema => ({ ...schema, type: [schema.type, 'null'] });
export const ref = (name: string): Schema => ({ $ref: '#/components/schemas/' + name });
export const orNull = (name: string): Schema => ({ oneOf: [ref(name), { type: 'null' }] });

// Mọi field bắt buộc, trừ các field trong optional.
export function obj(properties: Record<string, Schema>, optional: string[] = []): Schema {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

// Trang danh sách: next là giá trị `before` của trang sau, null là hết.
export const page = (items: Schema): Schema => obj({ items: list(items), next: nullable(int('Truyền vào `before` để lấy trang sau; null là hết')) });

export const before = int('Lấy các dòng có id nhỏ hơn số này (`next` của trang trước)');
export const okReply = obj({ ok: bool() });
export const empty = (description = 'Thành công, không có nội dung'): Reply => ({ description });
