/**
 * 编辑器统一导入中心弹窗（ImportHubDialog）：
 * - 顶部支持直接拖拽或选择任意支持的文件（图片多选 / SVG / DXF / DWG / .artverse.json），自动按格式分流
 * - 下方提供清晰的分类快捷卡片（本地图片、SVG 矢量、CAD 图纸、设计源文件、AI 参考图复刻、插入矢量二维码）
 */
import { useRef, useState } from 'react';
import { Icon, Modal } from '../components/ui.tsx';

export interface ImportHubDialogProps {
  onClose: () => void;
  onImportFiles: (files: File[]) => void;
  onOpenCad: () => void;
  onOpenUploadAsset: () => void;
  onOpenAiReplicate: () => void;
  onOpenQrCode: () => void;
  onExportDesignFile: () => void;
}

export function ImportHubDialog({
  onClose,
  onImportFiles,
  onOpenCad,
  onOpenUploadAsset,
  onOpenAiReplicate,
  onOpenQrCode,
  onExportDesignFile,
}: ImportHubDialogProps) {
  const anyFileRef = useRef<HTMLInputElement>(null);
  const imageFileRef = useRef<HTMLInputElement>(null);
  const svgFileRef = useRef<HTMLInputElement>(null);
  const designFileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  function forwardFiles(fileList: FileList | null | undefined) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    onClose();
    onImportFiles(files);
  }

  return (
    <Modal
      title="导入到画布"
      wide
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ marginRight: 'auto' }}
            onClick={() => {
              onClose();
              onExportDesignFile();
            }}
            title="下载完整无损工程文件（保留多画板、图层、字体、组件与参考线）"
          >
            <Icon name="download" size={14} /> 导出工程源文件 (.artverse.json)
          </button>
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="import-hub" data-import-hub="1">
        {/* 隐藏文件选择器 */}
        <input
          ref={anyFileRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif,.svg,image/svg+xml,.dxf,.dwg,.json,.artverse.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            forwardFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={imageFileRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          style={{ display: 'none' }}
          onChange={(e) => {
            forwardFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={svgFileRef}
          type="file"
          multiple
          accept=".svg,image/svg+xml"
          style={{ display: 'none' }}
          onChange={(e) => {
            forwardFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={designFileRef}
          type="file"
          accept=".json,.artverse.json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            forwardFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* 万能拖拽投递区 */}
        <div
          className={`import-dropzone${dragOver ? ' is-over' : ''}`}
          onClick={() => anyFileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            forwardFiles(e.dataTransfer.files);
          }}
        >
          <div className="import-dropzone-icon">
            <Icon name="upload" size={22} />
          </div>
          <div className="import-dropzone-title">点击选择文件，或直接将文件拖到这里（支持多选）</div>
          <div className="hint" style={{ fontSize: 12 }}>
            自动识别：PNG / JPG / WEBP / GIF 图片 · SVG 可编辑矢量 · DXF / DWG 工程图纸 · .artverse.json 源文件
          </div>
        </div>

        {/* 分类快捷卡片 */}
        <div className="import-hub-grid">
          <button type="button" className="import-card" onClick={() => imageFileRef.current?.click()}>
            <div className="import-card-head">
              <Icon name="image" size={18} />
              <span>导入本地图片</span>
            </div>
            <div className="hint">支持一次多选 PNG / JPG / WEBP，按原始比例自动落位并同步入素材库。</div>
          </button>

          <button type="button" className="import-card" onClick={() => svgFileRef.current?.click()}>
            <div className="import-card-head">
              <Icon name="pen" size={18} />
              <span>导入 SVG 矢量</span>
            </div>
            <div className="hint">解析为可编辑矢量路径、形状、文字与编组，任意缩放与改色。</div>
          </button>

          <button
            type="button"
            className="import-card"
            onClick={() => {
              onClose();
              onOpenCad();
            }}
          >
            <div className="import-card-head">
              <Icon name="dimension" size={18} />
              <span>导入 CAD 图纸 (DXF / DWG)</span>
            </div>
            <div className="hint">支持图层勾选、GBK/UTF-8 中文、1:1 物理尺寸与工程比例尺线框预览。</div>
          </button>

          <button type="button" className="import-card" onClick={() => designFileRef.current?.click()}>
            <div className="import-card-head">
              <Icon name="file" size={18} />
              <span>导入设计源文件 (.artverse.json)</span>
            </div>
            <div className="hint">导入本软件导出的无损工程文件，可选择追加为新画板或替换当前文档。</div>
          </button>

          <button
            type="button"
            className="import-card"
            onClick={() => {
              onClose();
              onOpenUploadAsset();
            }}
          >
            <div className="import-card-head">
              <Icon name="folder" size={18} />
              <span>高级素材上传（含裁切/授权）</span>
            </div>
            <div className="hint">上传图片前可先框选局部区域，并设置素材分类、标签与授权信息。</div>
          </button>

          <button
            type="button"
            className="import-card"
            onClick={() => {
              onClose();
              onOpenAiReplicate();
            }}
          >
            <div className="import-card-head">
              <Icon name="sparkles" size={18} />
              <span>AI 参考图智能复刻</span>
            </div>
            <div className="hint">上传海报/招牌参考图，一键反向拆解为可二次编辑的矢量设计稿。</div>
          </button>
        </div>

        <div className="import-hub-tip">
          <span>
            小技巧：日常创作时无需打开弹窗，可直接把本地文件<strong>拖到画布上</strong>，或在画布按 <kbd>Ctrl+V</kbd> 直接粘贴系统截图、SVG 代码或文本。
          </span>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => {
              onClose();
              onOpenQrCode();
            }}
          >
            <Icon name="grid" size={12} /> 插入矢量二维码
          </button>
        </div>
      </div>
    </Modal>
  );
}
