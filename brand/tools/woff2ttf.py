"""把 woff2 解成 ttf，供 ttf.ts 出轮廓（只依赖 fontTools + brotli）。"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'out', 'pylib'))
from fontTools.ttLib import TTFont  # noqa: E402


def main() -> int:
    src, dst = sys.argv[1], sys.argv[2]
    f = TTFont(src)
    f.flavor = None
    f.save(dst)
    print(dst, os.path.getsize(dst))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
