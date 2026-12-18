import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Trang giới thiệu (/) + SPA quản lý (/app/), phục vụ bởi pc-server-nest (src/web/spa.controller.ts).
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/app/',
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('../dist/web-app', import.meta.url)),
    emptyOutDir: true,
    assetsInlineLimit: 0, // CSP chỉ cho font từ 'self', không cho data:
  },
});
