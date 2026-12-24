"""Merge the generated parts, packages and PLAN- strip feeders into an OpenPnP config (OpenPnP must be closed).

    python merge_into_openpnp.py [config dir]      (default: ~/.openpnp2)
    python merge_into_openpnp.py --undo [config dir]   undo the last run (again: the run before it, ...)
    python merge_into_openpnp.py --replace-existing     also overwrite parts / packages the machine already had

Parts and packages are added by id. One that already exists in the config is left alone (the machine's own, tuned
there), unless an earlier run of this script added it (listed in pnp_stand_ids.txt in the config dir) or
--replace-existing is given. Every feeder with an id starting with PLAN- is replaced by the ones in feeders.xml.
A copy of each file is saved as <file>.bak-<time> first. Nothing else is changed.
"""
import re, shutil, sys, time
from pathlib import Path

here = Path(__file__).resolve().parent
args = [a for a in sys.argv[1:] if not a.startswith("--")]
do_undo = "--undo" in sys.argv[1:]
cfg = Path(args[0]) if args else Path.home() / ".openpnp2"
stamp = time.strftime("%Y%m%d-%H%M%S")


def backup(p):
    shutil.copy2(p, p.with_name(p.name + ".bak-" + stamp))


MANIFEST = cfg / "pnp_stand_ids.txt"  # "<tag> <id>" per line: what this script added, so only those get replaced later
replace_existing = "--replace-existing" in sys.argv[1:]


def load_manifest():
    return set(MANIFEST.read_text(encoding="utf-8").splitlines()) if MANIFEST.exists() else set()


def tip_ids():
    # nozzle tip name -> id from this machine's machine.xml: packages list compatible tips by id (NT1, TIP16b1a...),
    # which differ per machine, so the generated files carry the names (N045, N08, ...) and they're resolved here
    m = cfg / "machine.xml"
    if not m.exists():
        return {}
    out = {}
    for tag in re.findall(r"<nozzle-tip\s[^>]*>", m.read_text(encoding="utf-8")):
        i, n = re.search(r'(?<=\s)id="([^"]*)"', tag), re.search(r'(?<=\s)name="([^"]*)"', tag)
        if i:
            out[i.group(1)] = i.group(1)
            if n:
                out.setdefault(n.group(1), i.group(1))
    return out


def resolve_tips(item, tips, missing):
    def one(m):
        name = m.group(1)
        if name in tips:
            return "<string>%s</string>" % tips[name]
        missing.add(name)
        return ""  # unknown on this machine: left out (set it in the Packages tab)
    return re.sub(r"<string>([^<]*)</string>", one, item)


def merge_lib(fname, tag, root, mine):
    new = (here / fname).read_text(encoding="utf-8")
    items = re.findall(r"(<%s\s[^>]*?(?:/>|>[\s\S]*?</%s>))" % (tag, tag), new)
    if tag == "package":
        tips, missing = tip_ids(), set()
        items = [resolve_tips(it, tips, missing) for it in items]
        if missing:
            print("  nozzle tip(s) not on this machine, left unticked: %s" % ", ".join(sorted(missing)))
    dst = cfg / fname
    text = dst.read_text(encoding="utf-8") if dst.exists() else "<%s>\n</%s>\n" % (root, root)
    if dst.exists():
        backup(dst)
    text = text.replace("<%s/>" % root, "<%s>\n</%s>" % (root, root))
    added, updated, kept = 0, 0, []
    for it in items:
        pid = re.search(r'(?<=\s)id="([^"]*)"', it).group(1)
        # (?<=\s)id= : the attribute id, not part-id / package-id; works with id first or later in the tag
        pat = r"\s*<%s\s[^>]*?(?<=\s)id=\"%s\"[^>]*?(?:/>|>[\s\S]*?</%s>)" % (tag, re.escape(pid), tag)
        if re.search(pat, text):
            if "%s %s" % (tag, pid) not in mine and not replace_existing:
                kept.append(pid)  # the machine's own entry (tuned there): leave it alone
                continue
            text = re.sub(pat, "", text)
            updated += 1
        else:
            added += 1
        mine.add("%s %s" % (tag, pid))
        text = text.replace("</%s>" % root, "   %s\n</%s>" % (it, root), 1)
    dst.write_text(text, encoding="utf-8")
    print("%s: %d %s(s) added, %d updated (added by an earlier run)" % (dst, added, tag, updated))
    if kept:
        print("  kept the machine's own %s(s), not replaced: %s" % (tag, ", ".join(kept)))


def merge_feeders():
    dst = cfg / "machine.xml"
    if not dst.exists():
        print("no machine.xml in %s: feeders not merged" % cfg)
        return
    new = (here / "feeders.xml").read_text(encoding="utf-8")
    items = re.findall(r"(<feeder\s[\s\S]*?</feeder>)", new)
    text = dst.read_text(encoding="utf-8")
    backup(dst)
    text, n_old = re.subn(r"\s*<feeder\s[^>]*?(?<=\s)id=\"PLAN-[^\"]*\"[\s\S]*?</feeder>", "", text)
    if "<feeders/>" in text:
        text = text.replace("<feeders/>", "<feeders>\n      </feeders>", 1)
    block = "".join("\n         " + it.strip() for it in items)
    text = re.sub(r"(\n\s*)</feeders>", lambda m: block + m.group(1) + "</feeders>", text, count=1)
    dst.write_text(text, encoding="utf-8")
    print("%s: removed %d old PLAN- feeder(s), added %d" % (dst, n_old, len(items)))


def undo():
    # restore the newest backup set (all files of one run share the same stamp)
    baks = sorted(cfg.glob("*.bak-*"), key=lambda p: p.name.rsplit(".bak-", 1)[1])
    if not baks:
        sys.exit("no *.bak-<time> files in %s: nothing to undo" % cfg)
    last = baks[-1].name.rsplit(".bak-", 1)[1]
    for b in baks:
        if b.name.endswith(".bak-" + last):
            shutil.copy2(b, cfg / b.name.rsplit(".bak-", 1)[0])
            # used up: renamed (kept), so the next --undo steps back one more run
            b.rename(b.with_name(b.name.replace(".bak-", ".undone-")))
            print("restored %s from %s" % (b.name.rsplit(".bak-", 1)[0], b.name))
    print("Undone one run (backup kept as *.undone-%s). Run --undo again to go back further. Start OpenPnP." % last)


if __name__ == "__main__":
    if not cfg.is_dir():
        sys.exit("config dir not found: %s" % cfg)
    if do_undo:
        undo()
        sys.exit(0)
    mine = load_manifest()
    # the id list is backed up too (empty if this is the first run), so --undo forgets what it added
    MANIFEST.with_name(MANIFEST.name + ".bak-" + stamp).write_text("\n".join(sorted(mine)), encoding="utf-8")
    merge_lib("parts.xml", "part", "openpnp-parts", mine)
    merge_lib("packages.xml", "package", "openpnp-packages", mine)
    merge_feeders()
    MANIFEST.write_text("\n".join(sorted(mine)), encoding="utf-8")
    print("Done. Start OpenPnP and open the .job.xml.")
