"""Verify the 80-plate acceptance package with Python's standard library and Poppler."""
import csv
import hashlib
import io
import re
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "examples" / "door-order"
ns = "{http://www.w3.org/2000/svg}"
with zipfile.ZipFile(root / "delivery.zip") as archive:
    assert archive.testzip() is None
    rows = list(csv.DictReader(io.StringIO(archive.read("生产清单.csv").decode("utf-8-sig"))))
    assert len(rows) == 80 and len(archive.namelist()) == 241
    for row in rows:
        stem = row["文件名"]
        files = {}
        for folder, ext, field in [("生产", "pdf", "生产PDF_SHA256"), ("刀线", "svg", "刀线SVG_SHA256"), ("校稿", "svg", "校稿SVG_SHA256")]:
            data = archive.read(f"{folder}/{stem}.{ext}")
            assert hashlib.sha256(data).hexdigest() == row[field], stem
            files[folder] = data
            if row["编号"] == "101":
                (root / f"101-{folder}.{ext}").write_bytes(data)
        pdf = files["生产"]
        assert b"/Subtype /Image" in pdf and b"/Width 240" in pdf
        assert b" l" in pdf and b" c" in pdf
        for box, margin in [("TrimBox", 0), ("BleedBox", float(row["出血mm"]))]:
            x, y, right, top = map(float, re.search(rb"/" + box.encode() + rb"\s*\[([^\]]+)\]", pdf)[1].split())
            for pts, field in [(right - x, "宽mm"), (top - y, "高mm")]:
                assert abs(pts * 25.4 / 72 - float(row[field]) - margin * 2) < 0.001, stem
        proof = ET.fromstring(files["校稿"])
        assert not list(proof.iter(ns + "text"))
        assert next(proof.iter(ns + "image")).get("href").startswith("data:image/png;")
        cut = ET.fromstring(files["刀线"])
        assert cut.get("width") == row["宽mm"] + "mm"
        count = sum(p.get("d").upper().count("Z") for p in cut.iter(ns + "path"))
        assert count == (3 if row["编号"] == "101" else 1), stem

subprocess.run(["pdftoppm", "-scale-to", "900", "-singlefile", "-png", str(root / "101-生产.pdf"), str(root / "101-preview")], check=True)
print("80 plates, 240 SHA-256 checks, 160 physical page boxes, closed contours and embedded logos verified.")
