import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_TARGET = 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    // 显式绑定 IPv4，避免只监听 ::1 导致 127.0.0.1 访问不到
    host: '127.0.0.1',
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
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('react-dom') || id.includes('react-router') || id.includes('/react/')) return 'vendor-react';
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
