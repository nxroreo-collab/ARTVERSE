import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = process.env.PORT || '8787';
const API_TARGET = `http://127.0.0.1:${API_PORT}`;
const WEB_HOST = process.env.VITE_HOST || process.env.HOST || '127.0.0.1';

export default defineConfig({
  plugins: [react()],
  server: {
    // 默认显式绑定 IPv4 127.0.0.1；当使用 npm run dev:lan 或设置 HOST=0.0.0.0 时开放局域网访问
    host: WEB_HOST,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
      '/uploads': { target: API_TARGET, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('react-dom') || id.includes('react-router') || /[\\/]node_modules[\\/]react[\\/]/.test(id)) return 'vendor-react';
          if (id.includes('jspdf') || id.includes('svg2pdf') || id.includes('html2canvas') || id.includes('dompurify') || id.includes('canvg')) {
            return 'vendor-pdf';
          }
          if (id.includes('clipper-lib') || id.includes('svgpath')) return 'vendor-geometry';
          if (id.includes('papaparse') || id.includes('zod')) return 'vendor-data';
          return undefined;
        },
      },
    },
  },
});
