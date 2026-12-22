// Phiên bản phát hành dạng a.b.c (cùng quy tắc với src/updates/version-policy.ts ở server).
const pattern = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;

export function validVersion(value: string): boolean {
  return pattern.test(value);
}

// So sánh theo từng số; chuỗi không đúng dạng (rỗng, 'dev'...) coi là thấp nhất.
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => (pattern.test(value) ? value.split('.').map(Number) : [-1, -1, -1]);
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}
