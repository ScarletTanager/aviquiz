import datetime
import fcntl
import importlib.util
import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest

HERE=pathlib.Path(__file__).parent

def module(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

a=module('audit','photo-catalog-audit.py');collector=module('collector','browser-photo-collector.py')


class AuditTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);self.path=self.root/'queue.sqlite'
        self.c=collector.seasonal.worker.connect(self.path);collector.init(self.c)
        catalog=self.root/'catalog.json';catalog.write_text(json.dumps({'birds':[dict(id='norcar',name='Northern Cardinal',scientificName='Cardinalis cardinalis',taxonOrder=1,photos=[]),dict(id='wiltur',name='Wild Turkey',scientificName='Meleagris gallopavo',taxonOrder=2,photos=[])]}))
        collector.seasonal.seed(self.c,catalog)
        for ident,quarter in [('1',1),('2',1),('3',2)]:
            date='2024-02-01' if quarter==1 else '2024-05-01'
            self.c.execute('INSERT INTO photo_assets VALUES (?,?,?,?,?,?,?)',('norcar',ident,date,quarter,json.dumps({'id':ident,'observationDate':date}),'https://media.ebird.org/catalog',1))
        self.c.execute("UPDATE photo_quarter_jobs SET state=CASE quarter WHEN 1 THEN 'complete' WHEN 2 THEN 'partial' WHEN 3 THEN 'no_results' ELSE 'needs_review' END,last_checked=? WHERE species_id='norcar'",(datetime.datetime(2026,12,1,tzinfo=datetime.timezone.utc).timestamp(),))
        self.c.execute("DELETE FROM photo_quarter_jobs WHERE species_id='wiltur' AND quarter=1")
        self.c.execute("UPDATE photo_quarter_jobs SET state='complete' WHERE species_id='wiltur' AND quarter=4")
        self.c.executemany('INSERT INTO browser_photo_attempts VALUES (?,?,?)',[('norcar',4,3),('wiltur',3,2)])
        self.c.execute('UPDATE browser_photo_control SET blocked=1,challenges=2,retry_at=9999999999');self.c.commit()

    def tearDown(self):self.c.close();self.tmp.cleanup()

    def snapshot(self):
        return {t:[tuple(r) for r in self.c.execute('SELECT * FROM '+t+' ORDER BY 1,2')] for t in ['photo_quarter_jobs','photo_assets','species','browser_photo_attempts','browser_photo_control','hosts','events']}

    def test_read_only_audit_counts_actual_coverage_and_missing_jobs(self):
        before=self.snapshot();report=a.audit(self.path)
        self.assertEqual(report['species'],2);self.assertEqual(report['quarter_slots'],8)
        self.assertEqual(report['covered_quarters'],1);self.assertEqual(report['gap_quarters'],7)
        self.assertEqual(report['retry_candidates'],6);self.assertEqual(report['gaps_by_state']['missing'],1)
        self.assertEqual(before,self.snapshot())

    def test_explicit_requeue_preserves_photos_and_access_controls(self):
        before=self.snapshot();report=a.audit(self.path,retry=True,show=0)
        self.assertEqual(report['requeued'],6);self.assertEqual(report['gaps'],[])
        after=self.snapshot()
        for table in ['photo_assets','species','browser_photo_control','hosts']:self.assertEqual(before[table],after[table])
        self.assertEqual(self.c.execute("SELECT state FROM photo_quarter_jobs WHERE species_id='norcar' AND quarter=1").fetchone()[0],'complete')
        self.assertEqual(self.c.execute('SELECT COUNT(*) FROM browser_photo_attempts').fetchone()[0],0)
        self.assertEqual(self.c.execute("SELECT COUNT(*) FROM events WHERE outcome LIKE 'audit_gap_requeued:%'").fetchone()[0],6)
        self.assertEqual(a.audit(self.path,retry=True)['requeued'],0)

    def test_filters_and_batch_limit_are_explicit(self):
        report=a.audit(self.path,retry=True,species=['norcar'],quarters=[3],states=['no_results'],since='2026-12-01',limit=1)
        self.assertEqual(report['requeued'],1)
        self.assertEqual(self.c.execute("SELECT state FROM photo_quarter_jobs WHERE species_id='norcar' AND quarter=4").fetchone()[0],'needs_review')
        self.assertEqual(a.audit(self.path,since='2026-12-02T00:00:00-05:00')['selected_gap_quarters'],0)
        self.assertEqual(a.audit(self.path,retry=True,limit=1)['requeued'],1)

    def test_busy_queue_blocks_writes_but_allows_audit(self):
        before=self.snapshot()
        with open(str(self.path)+'.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.assertEqual(a.audit(self.path)['gap_quarters'],7)
            with self.assertRaisesRegex(a.AuditInputError,'Stop the collector'):a.audit(self.path,retry=True)
        self.assertEqual(before,self.snapshot())

    def test_failure_rolls_back_all_requeues(self):
        self.c.execute("CREATE TRIGGER deny_retry BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'fixture'); END");self.c.commit()
        before=self.snapshot()
        with self.assertRaises(sqlite3.IntegrityError):a.audit(self.path,retry=True)
        self.assertEqual(before,self.snapshot())

    def test_cli_is_read_only_and_rejects_invalid_selection(self):
        cmd=[sys.executable,str(HERE/'browser-photo-collector.py'),'audit','--db',str(self.path),'--show','0']
        before=self.snapshot();r=subprocess.run(cmd,capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(json.loads(r.stdout)['requeued'],0);self.assertEqual(before,self.snapshot())
        r=subprocess.run(cmd+['--retry-gaps','--species','unknown'],capture_output=True,text=True)
        self.assertNotEqual(r.returncode,0);self.assertEqual(json.loads(r.stderr)['code'],'AQ-COLLECT-002');self.assertEqual(before,self.snapshot())
        for kwargs in [dict(quarters=[5]),dict(states=['oops']),dict(since='not-a-date'),dict(limit=0)]:
            with self.assertRaises(a.AuditInputError):a.audit(self.path,**kwargs)

if __name__=='__main__':unittest.main()
