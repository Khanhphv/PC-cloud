import { createTheme, CSSVariablesResolver, MantineColorsTuple } from '@mantine/core';

// Theme "Hướng 2 · phòng điều khiển sáng" (bản thiết kế trên canvas, màn MTheme): nền giấy, chữ
// mực, một màu cam tín hiệu cho hành động chính. Màu trạng thái nằm ở styles.css (.tone-*).
const signal: MantineColorsTuple = [
  '#fff1ea', '#ffe0d2', '#ffbfa3', '#ff9b70', '#ff7d47', '#ff6a2e', '#ff5a1f', '#e54a12', '#c23d0b', '#9c2d04',
];

export const theme = createTheme({
  colors: { signal },
  primaryColor: 'signal',
  primaryShade: 6,
  // Chữ mực trên nút cam (6,4:1). Ngưỡng mặc định 0.3 cao hơn độ sáng của signal.6 (~0.29) nên
  // Mantine sẽ chọn chữ trắng (3:1, không đạt): phải hạ ngưỡng.
  autoContrast: true,
  luminanceThreshold: 0.25,
  black: '#16150f',
  // Font nhúng không có chữ Hán: lấy font hệ thống của Windows, macOS, Android.
  fontFamily: "'Be Vietnam Pro', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif",
  fontFamilyMonospace: "'JetBrains Mono', Consolas, monospace",
  headings: { fontFamily: "Fraunces, Georgia, 'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', serif", fontWeight: '600' },
  defaultRadius: 'md',
  radius: { md: '6px', lg: '8px' },
  respectReducedMotion: true,
});

// Nền trang (#f3f1ec) đặt ở styles.css: --mantine-color-body còn là nền của thẻ, bảng, header nên giữ trắng.
export const cssVariables: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-text': '#16150f',
    '--mantine-color-dimmed': '#5f5b50',
    '--mantine-color-placeholder': '#757063',
    '--mantine-color-default-border': '#ddd8cc',
    '--mantine-color-anchor': '#9c2d04',
    '--mantine-color-error': '#c4261b',
  },
  dark: {},
});
