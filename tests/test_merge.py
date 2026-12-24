"""The exported merge_into_openpnp.py against a throwaway OpenPnP config folder (never a real one).
Run: python3 -m unittest discover tests     (the script and its data are the checked copies in tests/golden)"""
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

PROJECT = Path(__file__).resolve().parent / "golden" / "openpnp-trays"
MACHINE = """<openpnp-machine>
   <machine class="org.openpnp.machine.reference.ReferenceMachine">
      <nozzle-tips>
         <nozzle-tip class="x" id="TIP1" name="N045"/>
         <nozzle-tip class="x" id="TIP2" name="N14"/>
      </nozzle-tips>
      <feeders>
         <feeder class="x" id="MINE-1" name="tuned by hand"><location x="1"/></feeder>
         <feeder class="x" id="PLAN-99" name="from an old plan"><location x="2"/></feeder>
      </feeders>
   </machine>
</openpnp-machine>
"""
TUNED = '<package version="1.1" id="C_0402_1005Metric" tuned="yes"><footprint/></package>'


class MergeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.prj, self.cfg = self.tmp / "project", self.tmp / "config"
        shutil.copytree(PROJECT, self.prj)
        self.cfg.mkdir()
        (self.cfg / "machine.xml").write_text(MACHINE)
        (self.cfg / "parts.xml").write_text("<openpnp-parts/>\n")
        (self.cfg / "packages.xml").write_text(f"<openpnp-packages>\n   {TUNED}\n</openpnp-packages>\n")
        self.before = self.config()

    def config(self):
        return {n: (self.cfg / n).read_text() for n in ("machine.xml", "parts.xml", "packages.xml")}

    def merge(self, *args):
        p = subprocess.run([sys.executable, self.prj / "merge_into_openpnp.py", *args, self.cfg], capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def ids(self, name, tag):
        return [e.get("id") for e in ET.parse(self.cfg / name).iter(tag)]  # also proves the file is still valid XML

    def exported(self, name, tag):
        return re.findall(rf'<{tag} [^>]*?(?<=\s)id="([^"]+)"', (self.prj / name).read_text())

    def test_adds_ours_and_keeps_the_machines_own(self):
        out = self.merge()
        feeders = self.exported("feeders.xml", "feeder")
        self.assertGreater(len(feeders), 0)
        self.assertEqual(self.ids("machine.xml", "feeder"), ["MINE-1", *feeders])  # the old PLAN-99 is replaced
        self.assertEqual(sorted(self.ids("parts.xml", "part")), sorted(self.exported("parts.xml", "part")))
        self.assertEqual(sorted(self.ids("packages.xml", "package")), sorted(self.exported("packages.xml", "package")))
        self.assertIn(TUNED, (self.cfg / "packages.xml").read_text())
        self.assertIn("kept the machine's own package(s), not replaced: C_0402_1005Metric", out)

    def test_nozzle_tips_become_this_machines_ids(self):
        self.merge()
        tips = {e.text for e in ET.parse(self.cfg / "packages.xml").iter("string")}
        self.assertTrue(tips and tips <= {"TIP1", "TIP2"}, tips)

    def test_second_run_changes_nothing(self):
        self.merge()
        once = {n: sorted(self.ids(n, t)) for n, t in (("machine.xml", "feeder"), ("parts.xml", "part"), ("packages.xml", "package"))}
        self.assertIn("0 part(s) added", self.merge())
        self.assertEqual({n: sorted(self.ids(n, t)) for n, t in (("machine.xml", "feeder"), ("parts.xml", "part"), ("packages.xml", "package"))}, once)

    def test_undo_restores_every_file(self):
        self.merge()
        self.assertNotEqual(self.config(), self.before)
        self.merge("--undo")
        self.assertEqual(self.config(), self.before)


if __name__ == "__main__":
    unittest.main()
