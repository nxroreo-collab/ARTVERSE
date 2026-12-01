/**
 * 重置本地数据：删除 data/ 下的数据库与上传文件，下次启动会重新写入内置模板与示例素材。
 * 用法：npm run reset
 */
import fs from 'node:fs';
import path from 'node:path';

const target = path.join(process.cwd(), 'data');
if (!fs.existsSync(target)) {
  console.log('[reset] data/ 不存在，无需重置');
  process.exit(0);
}
fs.rmSync(target, { recursive: true, force: true });
console.log(`[reset] 已删除 ${target}，下次启动将重新初始化`);
