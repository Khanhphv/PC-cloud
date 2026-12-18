// Lọc và sắp xếp bảng phía trình duyệt (hàm thuần, test ở test/web-format.test.ts).

// Khớp khi mọi từ cần tìm đều có trong một giá trị nào đó của dòng (không phân biệt hoa thường).
export function filterRows<T>(rows: readonly T[], query: string): readonly T[] {
  const words = query.toLocaleLowerCase('vi').split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((row) => {
    const text = valuesOf(row).join('\n').toLocaleLowerCase('vi');
    return words.every((word) => text.includes(word));
  });
}

function valuesOf(value: unknown): string[] {
  if (value === null || value === undefined || typeof value === 'boolean') return [];
  if (typeof value === 'object') return Object.values(value).flatMap(valuesOf);
  return [String(value)];
}

// So sánh 2 giá trị cùng cột; ô trống luôn nhỏ nhất, chữ so kiểu "PC-2" < "PC-10".
export function compareValues(a: unknown, b: unknown): number {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return Number(emptyB) - Number(emptyA);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), 'vi', { numeric: true });
}

export function sortRows<T>(rows: readonly T[], compare: ((a: T, b: T) => number) | undefined, descending: boolean): readonly T[] {
  if (!compare) return rows;
  return [...rows].sort((a, b) => descending ? compare(b, a) : compare(a, b));
}
