"""Inspect the installed app and run its tools with a fresh home and system-only PATH."""
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile

app = Path(sys.argv[1]).resolve(strict=True)
rt = app / "Contents/Resources/Runtime"
mach_signatures = {bytes.fromhex(magic) for magic in ("cffaedfe", "cafebabe", "cafebabf", "feedfacf")}
mach = []
links = 0
for file in app.rglob("*"):
    if file.is_symlink():
        if not app in file.resolve(strict=True).parents:
            raise ValueError(f"External link in app: {file}")
        links += 1
    elif file.is_file():
        with file.open("rb") as entry:
            if entry.read(4) in mach_signatures:
                mach.append(str(file))
assert mach
allowed = ("/System/Library/", "/usr/lib/", "@loader_path", "@rpath", "@executable_path")
def inspect(*args):
    return subprocess.check_output(list(args), text=True)
for binary in mach:
    commands = inspect("/usr/bin/otool","-l",binary)
    # LC_ID_DYLIB names the file itself. Only loading commands are dependencies.
    for lib in re.findall(r"cmd LC_(?:LOAD|LOAD_WEAK|REEXPORT|LOAD_UPWARD)_DYLIB\s+cmdsize \d+\s+name (.+?) \(offset", commands):
        if not lib.startswith(allowed):
            raise ValueError(f"Nonportable library in {binary}: {lib}")
    for rpath in re.findall(r"cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset", commands):
        if not rpath.startswith(allowed):
            raise ValueError(f"Nonportable runtime path in {binary}: {rpath}")
versions = {}
with tempfile.TemporaryDirectory() as home:
    env = {"HOME":home, "PATH":"/usr/bin:/bin", "LANG":"en_US.UTF-8"}
    def run(*cmd):
        return subprocess.check_output([str(s) for s in cmd], env=env, cwd=home, text=True, stderr=subprocess.STDOUT, timeout=15).strip()
    versions["node"] = run(rt/"node/bin/node","--version")
    versions["npm"] = run(rt/"node/bin/node",rt/"node/lib/node_modules/npm/bin/npm-cli.js","--version")
    versions["omp"] = run(rt/"bin/omp","--version")
    versions["git"] = run(rt/"bin/git","--version")
    assert rt in Path(run(rt/"bin/git","--exec-path")).resolve().parents
    versions["python"] = run(rt/"python/bin/python3","-I","-B","-c","import sys,json;print(sys.version.split()[0])")
    versions["chromium"] = run(rt/"chromium/chrome-headless-shell","--version")
info = plistlib.loads((app/"Contents/Info.plist").read_bytes())
print(json.dumps({"version":info["CFBundleShortVersionString"], "native_files":len(mach), "internal_symlinks":links, "tools":versions}, indent=2))
