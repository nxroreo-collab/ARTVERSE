"""用 resvg-py 把 SVG 栅格化成 PNG（headless Chrome 在受限环境跑不起来，改用纯 Rust 渲染器）。

用法：
  python brand/tools/render.py <in.svg> [<out.png>] [--width N] [--zoom Z] [--bg #rrggbb]
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'out', 'pylib'))
import resvg_py  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('dst', nargs='?')
    ap.add_argument('--width', type=int, default=None)
    ap.add_argument('--zoom', type=float, default=None)
    ap.add_argument('--bg', default=None)
    a = ap.parse_args()
    dst = a.dst or os.path.splitext(a.src)[0] + '.png'
    png = resvg_py.svg_to_bytes(svg_path=a.src, width=a.width, zoom=a.zoom, background=a.bg)
    with open(dst, 'wb') as f:
        f.write(bytes(png))
    print(f'{dst} ({len(png)} bytes)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
