"""Build a relocatable arm64 Mac app and drag-to-Applications disk image."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = json.loads((ROOT / "mac/runtimes.json").read_text())

def run(*args, **opts):
    return subprocess.run(list(map(str,args)), check=True, **opts)

def obtain(name, cache):
    spec = PACKAGES[name]
    file = cache / spec["archive"]
    if not file.is_file():
        with tempfile.NamedTemporaryFile(dir=cache,delete=False) as temp:
            pending = Path(temp.name)
        try:
            run("/usr/bin/curl","--fail","--location","--retry","2",spec["url"],"-o",pending)
            verify(pending,spec["sha256"])
            pending.replace(file)
        finally:
            if pending.exists(): pending.unlink()
    verify(file,spec["sha256"])
    return file

def verify(file, expected):
    digest=hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024), b""): digest.update(chunk)
    if digest.hexdigest()!=expected: raise ValueError("Runtime checksum mismatch for "+str(file))

def unpack(archive, out, strip=False):
    out.mkdir(parents=True)
    run("/usr/bin/tar","-xf",archive,"-C",out,*(["--strip-components","1"] if strip else []))

def build_icon(chromium, work, resources):
    # Use the packaged browser to preserve the SVG filters, masks and transparent corners.
    master = work / "Dialogue.png"
    run(chromium, "--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
        "--force-device-scale-factor=1", "--window-size=1024,1024", "--default-background-color=00000000",
        f"--user-data-dir={work / 'icon-renderer'}", f"--screenshot={master}",
        (ROOT / "mac/Dialogue_App_icon.svg").as_uri(), timeout=60)
    iconset = work / "Dialogue.iconset"
    iconset.mkdir()
    for points in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            pixels = points * scale
            suffix = "@2x" if scale == 2 else ""
            target = iconset / f"icon_{points}x{points}{suffix}.png"
            if pixels == 1024:
                shutil.copyfile(master, target)
            else:
                run("/usr/bin/sips", "-z", pixels, pixels, master, "--out", target, stdout=subprocess.DEVNULL)
    run("/usr/bin/iconutil", "-c", "icns", iconset, "-o", resources / "Dialogue.icns")

# Installed identity is stable across the display-name change and Sparkle upgrades.
PILOT_ID = "studio.idealogue.Dialogue.WorkspacePilot"
PILOT_DOMAINS = ["applinks:workspace-test.idealogue.studio", "webcredentials:workspace-test.idealogue.studio"]

def verify_workspace_image(image, version, build_number):
    """Check the signed app the tester actually receives, before the image is released."""
    expected = {
        "CFBundleName": "Dialogue",
        "CFBundleDisplayName": "Dialogue",
        "CFBundleIdentifier": PILOT_ID,
        "CFBundleExecutable": "Dialogue",
        "DialogueProfileName": "Dialogue Workspace Pilot",
        "CFBundleShortVersionString": version,
        "CFBundleVersion": str(build_number),
    }
    with tempfile.TemporaryDirectory() as mount:
        run("/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-quiet",
            "-mountpoint", mount, image)
        try:
            app = Path(mount) / "Dialogue.app"
            with (app / "Contents/Info.plist").open("rb") as stream:
                info = plistlib.load(stream)
            for key, value in expected.items():
                if info.get(key) != value:
                    raise ValueError(f"Installer {key} is {info.get(key)!r}, expected {value!r}")
            run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
        finally:
            run("/usr/bin/hdiutil", "detach", "-quiet", mount)

def workspace_entitlements(profile_path):
    profile = plistlib.loads(subprocess.check_output(["/usr/bin/security","cms","-D","-i",str(profile_path)]))
    import datetime
    if profile["ExpirationDate"] <= datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):
        raise ValueError("The workspace pilot provisioning profile expired.")
    ent = profile["Entitlements"]
    app_id = ent.get("com.apple.application-identifier")
    team = ent.get("com.apple.developer.team-identifier")
    prefixes = profile.get("ApplicationIdentifierPrefix", [])
    if not team or app_id not in [prefix+"."+PILOT_ID for prefix in prefixes]:
        raise ValueError("Use a Mac provisioning profile for the exact workspace pilot App ID.")
    allowed = ent.get("com.apple.developer.associated-domains", [])
    if "*" not in allowed and not all(domain in allowed for domain in PILOT_DOMAINS):
        raise ValueError("Enable Associated Domains on the workspace pilot App ID.")
    return {"com.apple.application-identifier":app_id,"com.apple.developer.team-identifier":team,
            "com.apple.developer.associated-domains":PILOT_DOMAINS,
            "keychain-access-groups":[app_id]}

def build(args):
    version=args.version
    if not re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", version): raise ValueError("Use three numeric version components")
    # The shared-workspace app is Main. The local-only build stays available
    # solely as an isolated updater and application test harness.
    pilot = not args.acceptance
    loopback = pilot and not args.workspace_profile
    if args.workspace_profile and not args.identity:
        raise ValueError("Supply the pilot Apple Development signing identity and a separate Mac provisioning profile.")
    if args.workspace_profile and (args.notary_profile or args.acceptance):
        raise ValueError("Use the browser-first workspace build for notarised distribution and the separate fixture for acceptance.")
    pilot_ent = workspace_entitlements(args.workspace_profile) if args.workspace_profile else None
    if not args.workspace_profile and bool(args.identity) != bool(args.notary_profile):
        raise ValueError("A distribution build requires both Developer ID and the notary keychain profile. Omit both for an internal build.")
    if args.build < 1:
        raise ValueError("Invalid build number")
    if bool(args.feed) != bool(args.public_key):
        raise ValueError("Supply both the appcast address and the Sparkle public key, or omit both.")
    if args.feed:
        if len(base64.b64decode(args.public_key,validate=True)) != 32:
            raise ValueError("Invalid Sparkle public key")
        feed = urlparse(args.feed)
        if not feed.hostname or feed.username or feed.password or (feed.scheme != "https" and
                not (not args.identity and feed.scheme == "http" and feed.hostname == "127.0.0.1")):
            raise ValueError("Use an HTTPS appcast, or an isolated 127.0.0.1 fixture for an internal build.")
    elif args.identity and not args.workspace_profile:
        raise ValueError("A signed release requires the approved HTTPS appcast and its public key.")
    cache=args.cache.resolve()
    cache.mkdir(parents=True,exist_ok=True)
    out=args.out.resolve()
    out.mkdir(parents=True,exist_ok=True)
    files={name:obtain(name,cache) for name in PACKAGES}
    internal=not bool(args.identity)
    app_name="Dialogue"
    tag="Internal" if internal else "Release"
    if pilot:
        tag="Main"
    if args.acceptance: tag="Acceptance"
    if args.acceptance and not internal: raise ValueError("The acceptance harness is only available for an ad-hoc candidate")
    image=out/f"Dialogue-{version}-{tag}-arm64.dmg"
    if image.exists() or (out/(app_name+".app")).exists(): raise FileExistsError("Choose an unused artifact directory")
    with tempfile.TemporaryDirectory(dir=out) as temp:
        work=Path(temp)
        app=work/(app_name+".app")
        contents=app/"Contents"
        resources=contents/"Resources"
        code=resources/"Application"
        rt=resources/"Runtime"
        executable=contents/"MacOS/Dialogue"
        executable.parent.mkdir(parents=True)
        code.mkdir(parents=True)
        for folder in ["assets","css","js","omp","server"]: shutil.copytree(ROOT/folder,code/folder)
        for fn in ["server.js","design-projects.html","design-systems-v2.html","workspace.html","settings.html","index.html","package.json","package-lock.json","LICENSE"]:
            shutil.copy2(ROOT/fn,code/fn)
        (code/"mac").mkdir()
        shutil.copy2(ROOT/"mac/backend.cjs",code/"mac/backend.cjs")
        if pilot:
            entry=resources/"WorkspaceEntry"
            shutil.copytree(ROOT/"workspaces/assets",entry/"assets")
            for source in ["assets/fonts/InterTight-Latin.woff2","assets/design-v2/projects.svg",
                           "assets/design-v2/settings.svg","assets/settings-v2/design-systems.svg","assets/empty-states/projects.png"]:
                asset_name="InterTight.woff2" if source.endswith(".woff2") else Path(source).name
                shutil.copyfile(ROOT/source,entry/"assets"/asset_name)
            for source in ["mac/workspace-entry.html","mac/entry.css","workspaces/style.css","workspaces/index.js",
                           "css/design-v2.css","js/workspace-client.js","mac/workspace-relay.js"]:
                shutil.copy2(ROOT/source,entry/Path(source).name)
            for asset_name in ["Line.svg","Line323553.svg"]:
                shutil.copy2(ROOT/"workspaces/assets"/asset_name,code/"assets/design-v2"/asset_name)
        unpack(files["node"],rt/"node",True)
        unpack(files["git"],rt/"git")
        unpack(files["python"],rt/"python",True)
        unpack(files["chromium"],rt/"chromium",True)
        build_icon(rt/"chromium/chrome-headless-shell",work,resources)
        (rt/"bin").mkdir()
        shutil.copy2(files["omp"],rt/"bin/omp")
        (rt/"bin/omp").chmod(0o755)
        shutil.copyfile(ROOT/"mac/git.sh",rt/"bin/git")
        (rt/"bin/git").chmod(0o755)
        unpack(files["sparkle"],work/"sparkle")
        frameworks=contents/"Frameworks"
        frameworks.mkdir()
        run("/usr/bin/ditto",work/"sparkle/Sparkle.framework",frameworks/"Sparkle.framework")
        licenses=resources/"Licenses"; shutil.copytree(ROOT/"mac/licenses",licenses)
        shutil.copy2(work/"sparkle/LICENSE",licenses/"Sparkle.txt")
        shutil.copy2(ROOT/"mac/runtimes.json",licenses/"Runtime-sources.json")
        run(rt/"node/bin/node", rt/"node/lib/node_modules/npm/bin/npm-cli.js","ci","--ignore-scripts","--omit=dev","--prefer-offline","--no-audit","--no-fund","--cache",cache/"npm-cache",cwd=code)
        # Runtime services occupy the Mac account's private application support directory.
        info={"CFBundleIdentifier":"studio.idealogue.Dialogue"+("."+tag if internal else ""),
              "CFBundleName":app_name,"CFBundleDisplayName":app_name,"CFBundleExecutable":"Dialogue",
              "CFBundleIconFile":"Dialogue.icns",
              "CFBundlePackageType":"APPL","CFBundleVersion":str(args.build),"CFBundleShortVersionString":version,
              "LSArchitecturePriority":["arm64"],"LSMinimumSystemVersion":"26.0","NSHighResolutionCapable":True,
              "DialogueProfileName":"Dialogue"+(" "+tag if internal else ""),
              # WebKit requires an explicit local HTTP exception for the per-preview subdomains.
              "NSAppTransportSecurity":{"NSAllowsLocalNetworking":True,"NSExceptionDomains":{
                  "preview.localhost":{"NSIncludesSubdomains":True,"NSExceptionAllowsInsecureHTTPLoads":True}}},
              "SUFeedURL":args.feed,"SUPublicEDKey":args.public_key,"SUEnableAutomaticChecks":True,
              "SUAutomaticallyUpdate":False,"SUScheduledCheckInterval":86400,"SUShowReleaseNotes":False}
        if pilot:
            info.update({"CFBundleIdentifier":PILOT_ID, "CFBundleURLTypes":[{"CFBundleURLName":PILOT_ID,"CFBundleURLSchemes":["dialogue-workspace-pilot"]}], "DialogueProfileName":"Dialogue Workspace Pilot"})
            if args.workspace_profile: shutil.copyfile(args.workspace_profile,contents/"embedded.provisionprofile")
        if not args.feed:
            info.pop("SUFeedURL")
            info.pop("SUPublicEDKey")
            info["SUEnableAutomaticChecks"] = False
        if args.acceptance:
            root=args.acceptance_root.resolve() if args.acceptance_root else None
            if not root or not str(root).startswith("/private/tmp/"): raise ValueError("Choose a disposable acceptance root in /private/tmp")
            info["DialogueAcceptanceRoot"]=str(root)
        (contents/"Info.plist").write_bytes(plistlib.dumps(info))
        sources=[ROOT/"mac/main.swift",ROOT/"mac/Updater.swift",ROOT/"mac/WorkspaceSessionStore.swift"]
        flags=[]
        if pilot:
            sources.append(ROOT/"mac/WorkspaceSignIn.swift")
            flags=["-D","DIALOGUE_WORKSPACE_PILOT"]
            if loopback:
                sources.append(ROOT/"mac/WorkspaceLoopback.swift")
                flags.extend(["-D","DIALOGUE_WORKSPACE_LOOPBACK"])
        if args.acceptance:
            flags=["-D","DIALOGUE_ACCEPTANCE"]; sources.extend([ROOT/"mac/tests/Acceptance.swift",ROOT/"mac/tests/Retest.swift",ROOT/"mac/tests/WindowHover.swift"])
        run("/usr/bin/xcrun","swiftc","-O","-target","arm64-apple-macos26.0","-module-cache-path",cache/"swift-modules","-F",frameworks,
            "-Xlinker","-rpath","-Xlinker","@executable_path/../Frameworks",*flags,*sources,"-o",executable)
        entitlements=None
        if pilot_ent:
            entitlements=work/"workspace-entitlements.plist"
            entitlements.write_bytes(plistlib.dumps(pilot_ent))
        sign_bundle(app,args.identity,entitlements)
        run("/usr/bin/codesign","--verify","--deep","--strict",app)
        stage=work/"image"; stage.mkdir()
        app.rename(stage/app.name)
        (stage/"Applications").symlink_to("/Applications")
        run("/usr/bin/hdiutil","create","-quiet","-fs","HFS+","-format","UDZO","-volname","Dialogue "+version+" "+tag,"-srcfolder",stage,work/"candidate.dmg")
        if args.identity:
            run("/usr/bin/codesign","--sign",args.identity,"--timestamp",work/"candidate.dmg")
            if args.notary_profile:
                run("/usr/bin/xcrun","notarytool","submit",work/"candidate.dmg","--keychain-profile",args.notary_profile,"--wait")
                run("/usr/bin/xcrun","stapler","staple",work/"candidate.dmg")
                run("/usr/bin/xcrun","stapler","validate",work/"candidate.dmg")
        if pilot:
            verify_workspace_image(work/"candidate.dmg",version,args.build)
        (stage/app.name).rename(out/app.name)
        (work/"candidate.dmg").rename(image)
        print(image,flush=True)

def sign_bundle(app,identity,entitlements=None):
    if not identity:
        run("/usr/bin/codesign","--force","--sign","-",app)
        return
    # Inside-out signing keeps nested frameworks and helpers valid. Give JIT
    # entitlements only to runtimes which execute JavaScript.
    for relative in sorted(app.rglob("*"), key=lambda p:len(p.parts),reverse=True):
        if relative.is_symlink(): continue
        bundle=relative.is_dir() and relative.suffix in [".app",".framework",".xpc",".bundle"]
        if not bundle:
            if not relative.is_file(): continue
            with relative.open("rb") as f: mach=f.read(4)
            if mach not in [bytes.fromhex(x) for x in ["cffaedfe","cafebabe","cafebabf","feedfacf"]]: continue
        ent=["--entitlements",ROOT/"mac/jit.plist"] if relative.name in ["node","omp","chrome-headless-shell"] else []
        if not ent and "Sparkle.framework" in relative.parts:
            ent=["--preserve-metadata=identifier,entitlements"]
        run("/usr/bin/codesign","--force","--timestamp","--options","runtime","--sign",identity,*ent,relative)
    ent=["--entitlements",entitlements] if entitlements else []
    run("/usr/bin/codesign","--force","--timestamp","--options","runtime","--sign",identity,*ent,app)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version",default="2.0.0")
    parser.add_argument("--build",type=int,default=20000)
    for key in ["cache","out"]: parser.add_argument("--"+key,type=Path,required=True)
    for key in ["public-key","feed"]: parser.add_argument("--"+key)
    pilot=parser.add_mutually_exclusive_group()
    pilot.add_argument("--workspace-loopback",action="store_true",help="Compatibility alias for the default Main browser-first build")
    pilot.add_argument("--workspace-profile",type=Path,help="Mac Associated Domains provisioning profile for the separate workspace pilot")
    parser.add_argument("--identity")
    parser.add_argument("--notary-profile")
    parser.add_argument("--acceptance",action="store_true",help="Isolated local-only fixture for native and updater acceptance")
    parser.add_argument("--acceptance-root",type=Path)
    build(parser.parse_args())
