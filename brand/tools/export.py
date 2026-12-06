"""把 brand/svg/*.svg 导出成 PNG 家族 + favicon.ico（用 resvg，不依赖浏览器）。

    python brand/tools/export.py
"""
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, os.path.join(ROOT, 'brand', 'out', 'pylib'))
import resvg_py  # noqa: E402

SVG = os.path.join(ROOT, 'brand', 'svg')
PNG = os.path.join(ROOT, 'brand', 'png')


def render(name, out, width=None, zoom=None):
    dst = os.path.join(PNG, out)
    data = resvg_py.svg_to_bytes(svg_path=os.path.join(SVG, name), width=width, zoom=zoom)
    with open(dst, 'wb') as f:
        f.write(bytes(data))
    print(f'  {out:<34}{len(data):>7} B')
    return bytes(data)


def ico(entries, out):
    """写一个多尺寸 ICO（内部直接放 PNG 数据，Vista 以后都支持）。"""
    n = len(entries)
    header = struct.pack('<HHH', 0, 1, n)
    offset = 6 + 16 * n
    dirs, blobs = b'', b''
    for size, data in entries:
        dirs += struct.pack('<BBBBHHII', size if size < 256 else 0, size if size < 256 else 0,
                            0, 0, 1, 32, len(data), offset)
        blobs += data
        offset += len(data)
    with open(os.path.join(ROOT, 'brand', out), 'wb') as f:
        f.write(header + dirs + blobs)
    print(f'  {out:<34}{os.path.getsize(os.path.join(ROOT, "brand", out)):>7} B')


def main() -> int:
    os.makedirs(PNG, exist_ok=True)
    print('标记：')
    for size in (512, 256, 128, 64):
        render('artverse-mark.svg', f'artverse-mark-{size}.png', width=size)
    for size in (48, 32, 16):
        render('artverse-mark-small.svg', f'artverse-mark-{size}.png', width=size)
    print('无底色 / 单色：')
    render('artverse-mark-flat.svg', 'artverse-mark-flat-256.png', width=256)
    render('artverse-mark-mono.svg', 'artverse-mark-mono-256.png', width=256)
    print('锁定组合：')
    render('artverse-logo-h.svg', 'artverse-logo-h@2x.png', zoom=2)
    render('artverse-logo-h-dark.svg', 'artverse-logo-h-dark@2x.png', zoom=2)
    render('artverse-logo-v.svg', 'artverse-logo-v@2x.png', zoom=2)
    render('artverse-logo-v-dark.svg', 'artverse-logo-v-dark@2x.png', zoom=2)
    print('favicon/ICO：')
    fav = {}
    for size in (16, 32, 48):
        fav[size] = render('artverse-favicon.svg', f'favicon-{size}.png', width=size)
    ico([(16, fav[16]), (32, fav[32]), (48, fav[48])], 'favicon.ico')
    render('artverse-app-icon.svg', 'apple-touch-icon-180.png', width=180)
    render('artverse-app-icon.svg', 'artverse-app-icon-512.png', width=512)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
