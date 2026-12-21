#!/usr/bin/env python3
"""Copies what the org chart needs from the official Font Awesome Free npm package into
vendor/fontawesome/: the three web fonts (solid, regular, brands), the licence, and icons.json,
a small list of every free icon: name -> [codepoint, styles] (s solid, r regular, b brands),
aliases included. The page loads a font only when an icon of that style is shown.

    npm pack @fortawesome/fontawesome-free   # check its integrity against `npm view ... dist.integrity`
    tar -xzf fortawesome-fontawesome-free-*.tgz
    python3 tools/fa_vendor.py package
"""
import json, shutil, sys
from pathlib import Path

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "vendor" / "fontawesome"
(out / "webfonts").mkdir(parents=True, exist_ok=True)
meta = json.loads((src / "metadata" / "icon-families.json").read_text())
version = json.loads((src / "package.json").read_text())["version"]
codes = {"solid": "s", "regular": "r", "brands": "b"}
icons = {}
for name, v in meta.items():
    styles = "".join(sorted({codes[s["style"]] for s in v.get("familyStylesByLicense", {}).get("free", [])
                             if s.get("family") == "classic" and s.get("style") in codes}, key="srb".index))
    if not styles:
        continue
    icons[name] = [v["unicode"], styles]
    for alias in (v.get("aliases") or {}).get("names") or []:
        icons.setdefault(alias, [v["unicode"], styles])
(out / "icons.json").write_text(json.dumps({"version": version, "icons": dict(sorted(icons.items()))}, separators=(",", ":")))
for f in ("fa-solid-900.woff2", "fa-regular-400.woff2", "fa-brands-400.woff2"):
    data = (src / "webfonts" / f).read_bytes()
    assert data[:4] == b"wOF2", f"{f} is not a woff2 font"
    (out / "webfonts" / f).write_bytes(data)
shutil.copy(src / "LICENSE.txt", out / "LICENSE.txt")
print(f"Font Awesome Free {version}: {len(icons)} names in {out}")
