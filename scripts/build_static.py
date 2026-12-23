"""Build only public files. Never copy the project tree or provider credentials."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--mode", choices=["dev", "test", "release"], default="release")
mode = parser.parse_args().mode
key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
if mode == "test":
    key = "browser-fixture"
elif (mode == "release" or key) and not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key):
    raise SystemExit("Set SUPABASE_PUBLISHABLE_KEY to a Supabase publishable browser key.")
dest = root / "dist" / mode
if dest.exists():
    shutil.rmtree(dest)
dest.mkdir(parents=True)
files = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")
for name in filter(None, files):
    path = Path(name)
    if path.parent == Path("."):
        if path.suffix not in {".js", ".css", ".html"} and name not in {
            "site.webmanifest", "favicon.ico", "robots.txt", "sitemap.xml", "vercel.json"
        }:
            continue
    elif path.parent != Path("assets") or path.suffix not in {".svg", ".png", ".webp", ".woff2"}:
        continue
    src = root / path
    target = dest / path
    target.parent.mkdir(exist_ok=True, parents=True)
    if path.suffix == ".html":
        target.write_text(src.read_text().replace('name="adsforecast-supabase-anon-key" content=""',
                                                 f'name="adsforecast-supabase-anon-key" content="{key}"'))
    else:
        shutil.copyfile(src, target)
print(f"Built {dest.relative_to(root)}")
