/**
 * 重新生成视觉基线。
 * 用法：npm run test:baseline
 */
process.env.UPDATE_VISUAL = '1';
await import('./visual.test.mjs');
