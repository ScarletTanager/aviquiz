#!/usr/bin/env python3
"""Small end-to-end fixture for geography extracts and collector handoff."""
import importlib.util
import json
import os
import shutil
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import unittest
import gzip
import fcntl
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
def module(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file); result=importlib.util.module_from_spec(spec);spec.loader.exec_module(result);return result
tests=module('aggregate_tests','test-ebd-aggregate-region.py')
geo=module('geo','ebd-geography-data.py')
cli=module('geo_cli','process-ebd.py')

class GeographyTests(tests.AggregateTests):
    def test_short_status_is_compact_scoped_and_preserves_default_json(self):
        jobs=self.root/'short-jobs';jobs.mkdir();states={}
        for scope,status in [('US-FL','completed'),('BR','failed'),('PE','running')]:
            folder=jobs/scope;folder.mkdir();states[scope]=dict(config={'scope':scope},status=status,phase='export')
            (folder/'state.json').write_text(json.dumps(states[scope]))
        command=[sys.executable,str(HERE/'process-ebd.py'),'--root',str(jobs),'status']
        def result(*args):
            r=subprocess.run(command+list(args),capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr);return r.stdout
        with (jobs/'PE'/'job.lock').open('a+') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            rows=[line.split() for line in result('--short').splitlines()]
            self.assertEqual(rows,[['GEOGRAPHY','STATUS'],['BR','failed'],['PE','running'],['US-FL','completed']])
            self.assertEqual([line.split() for line in result('US-FL','--short').splitlines()],[['GEOGRAPHY','STATUS'],['US-FL','completed']])
            self.assertEqual(result('US-FL','--short'),result('--short','US-FL'))
            self.assertEqual(json.loads(result('US-FL')),states['US-FL'])
        self.assertIn(['PE','interrupted'],[line.split() for line in result('--short').splitlines()])
        for scope,state in states.items():self.assertEqual(json.loads((jobs/scope/'state.json').read_text()),state)
        empty=self.root/'empty-jobs';empty.mkdir()
        r=subprocess.run([sys.executable,str(HERE/'process-ebd.py'),'--root',str(empty),'status','--short'],capture_output=True,text=True)
        self.assertEqual(r.stdout.split(),['GEOGRAPHY','STATUS'])

    def test_resume_limit_overrides_and_disk_admission(self):
        jobs=self.root/'resume-limits';job=jobs/'US-CA';job.mkdir(parents=True)
        original=dict(status='failed',completed={},error='resource limit',config=dict(
            scope='US-CA',disk_bytes=20*cli.GIB,seconds=86400,
            reserve_free_bytes=60*cli.GIB,memory_bytes=768*1024**2))
        path=job/'state.json';path.write_text(json.dumps(original))
        def invoke(options,used=21,free=100):
            captured=[]
            def launch(folder,info,handle,scheduler,**kwargs):
                captured.append(info);handle.close();scheduler.close();return 0
            command=['process-ebd','--root',str(jobs),'start','US-CA','--resume',*options]
            with patch.object(sys,'argv',command),patch.object(cli,'launch_worker',side_effect=launch),patch.object(cli.data.b,'directory_bytes',return_value=used*cli.GIB),patch.object(cli.shutil,'disk_usage',return_value=type('Disk',(),{'free':free*cli.GIB})()):
                cli.main()
            self.assertEqual(json.loads(path.read_text()),original)
            return captured[0]['config']
        config=invoke(['--disk-gib','50','--hours','48'],free=90)
        self.assertEqual(config['disk_bytes'],50*cli.GIB);self.assertEqual(config['seconds'],48*3600)
        config=invoke([],used=1)
        self.assertEqual(config,original['config'])
        for options,used,free,message in [([],21,100,'exceeds disk budget'),(['--disk-gib','50'],21,88,'Insufficient free disk'),(['--disk-gib','151'],1,300,'Invalid limits'),(['--hours','0'],1,100,'Invalid limits')]:
            with self.subTest(options=options,free=free),self.assertRaisesRegex(ValueError,message):invoke(options,used,free)
        original['config'].update(disk_bytes=50*cli.GIB,seconds=48*3600)
        path.write_text(json.dumps(original))
        self.assertEqual(invoke([],used=21,free=90),original['config'])

    def _cleanup_fixture(self):
        self._export_name_update_case('Emberiza pusilla','Schoeniclus pusillus','Little Bunting','litbun','Emberizidae')
        jobs=self.root/'archive-jobs';job=jobs/'US-NC';job.mkdir(parents=True)
        stage=job/'export-1';stage.mkdir();shutil.copytree(self.root/'export'/'serving',stage/'serving')
        package=stage/'serving';manifest=package/'package.json';m=json.loads(manifest.read_text())
        files={**m['files'],'package.json':dict(bytes=manifest.stat().st_size,sha256=geo.p.checksum(manifest))}
        receipt=self.root/'archive-receipt.json';receipt.write_text(json.dumps(dict(schema='aviquiz-ebd-package-archive-v1',bucket='aviquiz-data',geography='US-NC',revision=m['revision'],files=files,verification='download-sha256',network='vpc-private',verifiedAt='2026-12-03T00:00:00Z')))
        for folder,name in [('extract-1','observations.tsv.gz'),('aggregate-1','daily.sqlite'),('aggregate-2','reconciliation.private.sqlite')]:
            d=job/folder;d.mkdir();(d/name).write_bytes(b'fixture data');(d/'stage.json').write_text('{}')
        (job/'recover_extract-1.manifest.json').write_text('{}')
        info=dict(status='completed',completed=dict(export=dict(package=str(package))))
        (job/'state.json').write_text(json.dumps(info))
        return jobs,job,receipt,package

    def test_verified_cleanup_preserves_package_reports_and_clear_resume(self):
        jobs,job,receipt,package=self._cleanup_fixture()
        args=type('Args',(),dict(scope='US-NC',receipt=receipt))()
        before=geo.p.checksum(package/'package.json')
        with (job/'job.lock').open('a+') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaisesRegex(ValueError,'running job'):cli.cleanup_job(args,jobs)
        self.assertEqual(cli.cleanup_job(args,jobs),0)
        info=cli.state(job);self.assertEqual(info['status'],'archived');self.assertEqual(len(info['archive']['deleted']),3)
        self.assertFalse((job/'aggregate-1'/'daily.sqlite').exists());self.assertTrue((job/'aggregate-1'/'stage.json').exists());self.assertTrue((job/'recover_extract-1.manifest.json').exists())
        self.assertEqual(geo.p.checksum(package/'package.json'),before)
        self.assertEqual(cli.cleanup_job(args,jobs),0)
        with patch.object(sys,'argv',['process-ebd','--root',str(jobs),'start','US-NC','--resume']),self.assertRaisesRegex(ValueError,'archived'):
            cli.main()

    def test_cleanup_refuses_mismatched_receipt_and_symlink(self):
        jobs,job,receipt,package=self._cleanup_fixture();args=type('Args',(),dict(scope='US-NC',receipt=receipt))()
        original=receipt.read_text();r=json.loads(original);r['revision']='wrong';receipt.write_text(json.dumps(r))
        with self.assertRaisesRegex(ValueError,'receipt'):cli.cleanup_job(args,jobs)
        self.assertEqual(cli.state(job)['status'],'completed');self.assertTrue((job/'aggregate-1'/'daily.sqlite').exists())
        receipt.write_text(original);target=job/'aggregate-1'/'daily.sqlite';target.unlink();target.symlink_to(package/'package.json')
        with self.assertRaisesRegex(ValueError,'symbolic'):cli.cleanup_job(args,jobs)
        self.assertEqual(cli.state(job)['status'],'completed')

    def test_cleanup_interruption_is_retryable_and_blocks_resume(self):
        jobs,job,receipt,package=self._cleanup_fixture();args=type('Args',(),dict(scope='US-NC',receipt=receipt))()
        unlink=Path.unlink;count=0
        def interrupted(file,*a,**kw):
            nonlocal count
            count+=1
            if count==2:raise OSError('simulated interruption')
            return unlink(file,*a,**kw)
        with patch.object(Path,'unlink',interrupted),self.assertRaisesRegex(OSError,'interruption'):cli.cleanup_job(args,jobs)
        self.assertEqual(cli.state(job)['status'],'cleaning')
        with patch.object(sys,'argv',['process-ebd','--root',str(jobs),'start','US-NC','--resume']),self.assertRaisesRegex(ValueError,'archived'):
            cli.main()
        self.assertEqual(cli.cleanup_job(args,jobs),0);self.assertEqual(cli.state(job)['status'],'archived')

    def test_resource_limit_diagnostics_distinguish_thresholds(self):
        config=dict(reserve_free_bytes=60,disk_bytes=20,seconds=24,memory_bytes=768)
        observed=dict(free_bytes=61,job_bytes=19,elapsed_seconds=23,rss_bytes=767)
        self.assertEqual(cli.resource_violations(observed,config),[])
        for field,value,reason in [('free_bytes',59,'free_disk'),('job_bytes',21,'job_disk'),('elapsed_seconds',25,'runtime'),('rss_bytes',769,'memory')]:
            with self.subTest(reason=reason):self.assertEqual(cli.resource_violations(dict(observed,**{field:value}),config),[reason])
        self.assertEqual(cli.resource_violations(dict(observed,rss_bytes=None),config),[])

    def append_taxon(self, inputs, scientific='Deconychura [undescribed form]', category='form'):
        path=Path(inputs['manifest']);manifest=json.loads(path.read_text());entry=manifest['partitions'][0]
        file=path.parent/entry['files']['observations']['path']
        with gzip.open(file,'rt') as f: lines=f.readlines()
        fields=geo.p.PROJECTION['observations'];values=lines[1].rstrip('\n').split('\t');row=dict(zip(fields,values))
        row.update({'TAXON CONCEPT ID':'TU','CATEGORY':category,'SCIENTIFIC NAME':scientific,'COMMON NAME':'Undescribed test bird'})
        with gzip.open(file,'wt') as f:f.writelines(lines);f.write('\t'.join(row[k] for k in fields)+'\n')
        entry['rows']['observations']+=1;entry['files']['observations'].update(bytes=file.stat().st_size,sha256=geo.p.checksum(file))
        path.write_text(json.dumps(manifest))

    def legacy_job(self):
        inputs=self.inputs();self.append_taxon(inputs)
        jobs=self.root/'jobs';job=jobs/'US-NC';extract=job/'extract-legacy';extract.mkdir(parents=True)
        taxonomy=self.root/'current.json';taxonomy.write_text(json.dumps([
            dict(sciName='Avis test',comName='Test bird',speciesCode='testbird',category='species',familySciName='Testidae',taxonOrder=1),
            dict(sciName='Setophaga kirtlandii',comName="Kirtland's Warbler",speciesCode='kirwar',category='species',familySciName='Parulidae',taxonOrder=2)]))
        config=dict(scope='US-NC',parent=None,manifest=inputs['manifest'],taxonomy=str(taxonomy),shared_photo_db=str(self.root/'photos.sqlite'),
                    first_year=2017,last_year=2025,photo_sources=[],seconds=3600,disk_bytes=geo.GIB,memory_bytes=768*1024**2,reserve_free_bytes=0)
        result=geo.extract(dict(config,directory=str(extract),_deadline=time.monotonic()+60))
        # Mimic the old failure: the gzipped extracts survive, final manifests do not.
        Path(result['manifest']).unlink();Path(result['profile']).unlink();Path(result['taxonomy_exclusions']).unlink()
        (extract/'stage.json').write_text(json.dumps(dict(config,directory=str(extract))))
        (extract/'error.log').write_text('ValueError: Source species parents unresolved; see taxonomy-unresolved.json\n')
        info=dict(config=config,status='failed',phase='extract',completed={},stage_directory=str(extract),error='legacy taxonomy failure')
        (job/'state.json').write_text(json.dumps(info))
        return jobs,job,extract,config

    def test_undescribed_form_excluded_but_effort_and_named_species_retained(self):
        jobs,job,extract,config=self.legacy_job();recovery=job/'recovery';recovery.mkdir()
        result=geo.recover_extract(dict(config,directory=str(recovery),extract_directory=str(extract),recovery_manifest=str(job/'recovered.manifest.json'),_deadline=time.monotonic()+60))
        profile=json.loads(Path(result['profile']).read_text());self.assertEqual(profile['taxon_exclusions'][0]['rows'],1)
        self.assertEqual(profile['taxon_exclusions'][0]['reason'],'undescribed_form_without_species_identity')
        aggregate=self.root/'recovered-aggregate';aggregate.mkdir()
        report=geo.aggregate.aggregate(dict(config,directory=str(aggregate),region='US-NC',manifest=result['manifest'],taxonomy_profile=result['profile'],max_file_bytes=geo.GIB))
        self.assertEqual(report['observation_outcomes']['excluded_taxon:undescribed_form_without_species_identity'],1)
        self.assertEqual(len(report['taxon_exclusions']),1)
        with sqlite3.connect(aggregate/'daily.sqlite') as c:
            self.assertEqual(c.execute("SELECT SUM(checklist_count) FROM ebd_effort_day WHERE place_id='US-NC'").fetchone()[0],5)
            self.assertEqual(c.execute("SELECT COUNT(*) FROM ebd_taxon WHERE taxon_key='TU'").fetchone()[0],0)

    def test_unknown_named_form_still_fails(self):
        inputs=self.inputs();self.append_taxon(inputs,'Unknownus validus')
        out=self.root/'extract';out.mkdir()
        with self.assertRaisesRegex(ValueError,'parents unresolved'):
            geo.extract(dict(scope='US-NC',manifest=inputs['manifest'],directory=str(out),_deadline=time.monotonic()+60,reserve_free_bytes=0))
        self.assertEqual(json.loads((out/'taxonomy-unresolved.json').read_text()),['Unknownus validus'])
        self.assertIsNone(geo.aggregate.taxon_exclusion('species','Deconychura [undescribed form]'))

    def assert_placeholder_recovers(self, scientific, reason):
        inputs=self.inputs();self.append_taxon(inputs,scientific)
        out=self.root/'br-extract';out.mkdir()
        config=dict(scope='US-NC',parent=None,manifest=inputs['manifest'],directory=str(out),_deadline=time.monotonic()+60,reserve_free_bytes=0)
        result=geo.extract(config)
        profile=json.loads(Path(result['profile']).read_text())
        self.assertEqual(profile['taxonomy_policy'],'source-taxonomy-v3')
        self.assertEqual(profile['taxon_exclusions'][0]['rows'],1)
        self.assertEqual(profile['taxon_exclusions'][0]['reason'],reason)
        recovery=self.root/'br-recovery';recovery.mkdir()
        (out/'stage.json').write_text(json.dumps({k:v for k,v in config.items() if not k.startswith('_')}))
        recovered=geo.recover_extract(dict(config,directory=str(recovery),extract_directory=str(out),recovery_manifest=str(self.root/'br.manifest.json')))
        self.assertEqual(json.loads(Path(recovered['profile']).read_text())['taxon_exclusions'],profile['taxon_exclusions'])
        for category in ('species','issf','intergrade'):
            self.assertIsNone(geo.aggregate.taxon_exclusion(category,scientific))

    def test_brazil_undescribed_placeholder_recovers(self):
        self.assert_placeholder_recovers('Synallaxis [undescribed Amazonian form]','undescribed_form_without_species_identity')
        self.assertIsNone(geo.aggregate.taxon_exclusion('form','Synallaxis [unknown form]'))

    def test_brazil_unrecognized_placeholder_recovers(self):
        self.assert_placeholder_recovers('Phaethornis maranhaoensis [unrecognized species]','unrecognized_form_without_species_identity')
        self.assertIsNone(geo.aggregate.taxon_exclusion('form','Phaethornis maranhaoensis'))

    def test_recovery_refuses_changed_truncated_or_missing_extract(self):
        jobs,job,extract,config=self.legacy_job();out=job/'recovery';out.mkdir()
        settings=dict(config,directory=str(out),extract_directory=str(extract),recovery_manifest=str(job/'recovered.manifest.json'),_deadline=time.monotonic()+60)
        file=extract/'observations.tsv.gz';original=file.read_bytes()
        with gzip.open(file,'rt') as f:lines=f.readlines()
        for content in [original[:-10],gzip.compress((''.join(lines[:-1])).encode()),gzip.compress((''.join(lines+[lines[-1]])).encode())]:
            file.write_bytes(content)
            with self.assertRaises((ValueError,EOFError,OSError)):geo.recover_extract(settings)
            self.assertFalse((job/'recovered.manifest.json').exists())
        file.write_bytes(original);file.unlink()
        with self.assertRaises(OSError):geo.recover_extract(settings)

    def test_recovery_cli_preflight_and_background_completion(self):
        jobs,job,extract,config=self.legacy_job();command=[sys.executable,str(HERE/'process-ebd.py'),'--root',str(jobs)]
        state_before=(job/'state.json').read_bytes();files={p.name:(p.read_bytes(),p.stat().st_mtime_ns) for p in extract.glob('*.tsv.gz')}
        checked=subprocess.run(command+['recover','US-NC','--check-only'],capture_output=True,text=True)
        self.assertEqual(checked.returncode,0,checked.stderr);summary=json.loads(checked.stdout)
        self.assertTrue(summary['extracts_validated']);self.assertEqual(len(summary['taxon_exclusions']),1)
        self.assertEqual((job/'state.json').read_bytes(),state_before);self.assertFalse(Path(config['shared_photo_db']).exists())
        with (job/'job.lock').open('a+') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            blocked=subprocess.run(command+['recover','US-NC'],capture_output=True,text=True)
            self.assertNotEqual(blocked.returncode,0);self.assertIn('running job',blocked.stderr)
        started=subprocess.run(command+['recover','US-NC'],capture_output=True,text=True)
        self.assertEqual(started.returncode,0,started.stderr)
        try:
            for _ in range(300):
                info=json.loads((job/'state.json').read_text())
                if info['status'] in ('completed','failed'):break
                time.sleep(.1)
            self.assertEqual(info['status'],'completed',json.dumps(info))
            self.assertIn('recovered_from',info['completed']['extract']);self.assertTrue(Path(info['completed']['export']['package']).is_dir())
            geo.packages.validate(info['completed']['export']['package'])
            self.assertTrue(Path(info['recovery_state_backup']).is_file())
            for name,(content,mtime) in files.items():
                self.assertEqual((extract/name).read_bytes(),content);self.assertEqual((extract/name).stat().st_mtime_ns,mtime)
            repeated=subprocess.run(command+['recover','US-NC'],capture_output=True,text=True);self.assertNotEqual(repeated.returncode,0)
        finally:
            subprocess.run(command+['stop','US-NC'],capture_output=True,text=True)

    def test_recovery_resolves_named_parent_from_foreign_partition(self):
        inputs=self.inputs();self.append_taxon(inputs,'Validus externus','issf')
        manifest_path=Path(inputs['manifest']);manifest=json.loads(manifest_path.read_text());foreign=manifest['partitions'][1]
        with gzip.open(manifest_path.parent/foreign['files']['sampling']['path'],'rt') as f:
            fields=f.readline().strip().split('\t');sample=dict(zip(fields,f.readline().rstrip('\n').split('\t')))
        row={k:sample.get(k,'') for k in geo.p.PROJECTION['observations']};row.update({'TAXON CONCEPT ID':'TV','CATEGORY':'species','SCIENTIFIC NAME':'Validus externus','COMMON NAME':'External bird','OBSERVATION COUNT':'1','APPROVED':'1'})
        file=manifest_path.parent/foreign['files']['observations']['path']
        with gzip.open(file,'wt') as f:f.write('\t'.join(geo.p.PROJECTION['observations'])+'\n');f.write('\t'.join(row[k] for k in geo.p.PROJECTION['observations'])+'\n')
        foreign['rows']['observations']=1;foreign['files']['observations'].update(bytes=file.stat().st_size,sha256=geo.p.checksum(file));manifest_path.write_text(json.dumps(manifest))
        job=self.root/'job';extract=job/'extract';extract.mkdir(parents=True)
        config=dict(scope='US-NC',parent=None,manifest=inputs['manifest'],directory=str(extract),reserve_free_bytes=0,_deadline=time.monotonic()+60)
        original=geo.extract(config);Path(original['manifest']).unlink();Path(original['profile']).unlink()
        (extract/'stage.json').write_text(json.dumps({k:v for k,v in config.items() if not k.startswith('_')}))
        out=job/'recovery';out.mkdir()
        recovered=geo.recover_extract(dict(config,directory=str(out),extract_directory=str(extract),recovery_manifest=str(job/'recovered.manifest.json')))
        profile=json.loads(Path(recovered['profile']).read_text())
        self.assertEqual(profile['external_species_parents']['TV'][1],'Validus externus')
        self.assertEqual(profile['parent_provenances'][0]['region'],'US-VA')

    def test_recovery_enforces_free_disk_floor_without_state_changes(self):
        import argparse
        cli=module('recovery_cli','process-ebd.py')
        jobs,job,extract,config=self.legacy_job();before=(job/'state.json').read_bytes()
        usage=shutil.disk_usage(jobs)
        with patch.object(cli.shutil,'disk_usage',return_value=type(usage)(usage.total,usage.used,59*geo.GIB)):
            with self.assertRaisesRegex(ValueError,'60 GiB safety margin'):
                cli.recover_job(argparse.Namespace(scope='US-NC',extract_dir=None,hours=None,disk_gib=None,check_only=True),jobs)
        self.assertEqual((job/'state.json').read_bytes(),before)

    def test_shared_queue_keeps_collected_coverage(self):
        catalog=self.root/'catalog.json';db=self.root/'photos.sqlite'
        photos=[dict(id=str(q*10+i),observationDate=f'2025-{(q-1)*3+1:02}-01') for q in range(1,5) for i in range(2)]
        bird=dict(id='sharedbird',name='Shared bird',scientificName='Avis test',taxonOrder=1,photos=photos)
        catalog.write_text(json.dumps({'birds':[bird]}));c=geo.seasonal.worker.connect(db);geo.seasonal.init(c);geo.seasonal.seed(c,catalog)
        catalog.write_text(json.dumps({'birds':[{**bird,'photos':[]}]}));geo.seasonal.seed(c,catalog)
        self.assertEqual(c.execute('select count(*) from photo_assets').fetchone()[0],8)
        self.assertEqual(c.execute("select count(*) from photo_quarter_jobs where state='complete'").fetchone()[0],4)
        self.assertEqual(len(json.loads(c.execute('select photos from species').fetchone()[0])),8)
        self.assertEqual(geo.seasonal.plan(c,10),[]);c.close()

    def test_reviewed_scientific_name_update_is_exact_and_preserves_unknown_failures(self):
        target=dict(sciName='Schoeniclus pusillus',comName='Little Bunting',speciesCode='litbun',category='species')
        self.assertEqual(geo.reference_taxon('Emberiza pusilla',{'Schoeniclus pusillus':target}),target)
        self.assertIsNone(geo.reference_taxon('Emberiza pusilla',{'Schoeniclus pusillus':dict(target,speciesCode='wrong')}))
        self.assertIsNone(geo.reference_taxon('Unknownus validus',{'Schoeniclus pusillus':target}))
        # An exact older reference takes precedence over an alias; no merge is guessed.
        direct=dict(target,sciName='Emberiza pusilla')
        self.assertEqual(geo.reference_taxon('Emberiza pusilla',{'Emberiza pusilla':direct,'Schoeniclus pusillus':target}),direct)

    def test_pacific_wren_name_update_is_guarded(self):
        target=dict(sciName='Nannus pacificus',comName='Pacific Wren',speciesCode='pacwre1',category='species')
        self.assertEqual(geo.reference_taxon('Troglodytes pacificus',{'Nannus pacificus':target}),target)
        self.assertIsNone(geo.reference_taxon('Troglodytes pacificus',{}))
        self.assertIsNone(geo.reference_taxon('Troglodytes pacificus',{'Nannus pacificus':dict(target,speciesCode='wrong')}))
        direct=dict(target,sciName='Troglodytes pacificus')
        self.assertEqual(geo.reference_taxon('Troglodytes pacificus',{'Troglodytes pacificus':direct,'Nannus pacificus':target}),direct)

    def test_rustic_bunting_name_update_is_guarded(self):
        target=dict(sciName='Schoeniclus rusticus',comName='Rustic Bunting',speciesCode='rusbun',category='species')
        self.assertEqual(geo.reference_taxon('Emberiza rustica',{'Schoeniclus rusticus':target}),target)
        self.assertIsNone(geo.reference_taxon('Emberiza rustica',{}))
        self.assertIsNone(geo.reference_taxon('Emberiza rustica',{'Schoeniclus rusticus':dict(target,speciesCode='wrong')}))
        self.assertIsNone(geo.reference_taxon('Emberiza rustica',{'Schoeniclus pusillus':dict(target,speciesCode='litbun')}))
        direct=dict(target,sciName='Emberiza rustica')
        self.assertEqual(geo.reference_taxon('Emberiza rustica',{'Emberiza rustica':direct,'Schoeniclus rusticus':target}),direct)

    def test_export_rustic_bunting_retains_source_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza rustica','Schoeniclus rusticus','Rustic Bunting','rusbun','Emberizidae')

    def test_export_name_update_retains_source_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza pusilla','Schoeniclus pusillus','Little Bunting','litbun','Emberizidae')

    def test_export_pacific_wren_retains_source_facts_and_collector_identity(self):
        self._export_name_update_case('Troglodytes pacificus','Nannus pacificus','Pacific Wren','pacwre1','Troglodytidae')

    def test_alaska_bunting_name_updates_are_guarded(self):
        cases=[('Emberiza aureola','Schoeniclus aureolus','yebbun'),
               ('Emberiza chrysophrys','Schoeniclus chrysophrys','yebbun1'),
               ('Emberiza pallasi','Schoeniclus pallasi','palbun'),
               ('Emberiza variabilis','Schoeniclus variabilis','grybun')]
        for source,target,code in cases:
            with self.subTest(source=source):
                record=dict(sciName=target,speciesCode=code)
                self.assertEqual(geo.reference_taxon(source,{target:record}),record)
                self.assertIsNone(geo.reference_taxon(source,{}))
                self.assertIsNone(geo.reference_taxon(source,{target:dict(record,speciesCode='wrong')}))
                self.assertIsNone(geo.reference_taxon(source,{'Wrongus name':record}))
                direct=dict(sciName=source,speciesCode='original')
                self.assertEqual(geo.reference_taxon(source,{source:direct,target:record}),direct)
        self.assertIsNone(geo.reference_taxon('Emberiza unknown',{}))

    def test_export_yellow_breasted_bunting_preserves_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza aureola','Schoeniclus aureolus','Yellow-breasted Bunting','yebbun','Emberizidae')

    def test_export_yellow_browed_bunting_preserves_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza chrysophrys','Schoeniclus chrysophrys','Yellow-browed Bunting','yebbun1','Emberizidae')

    def test_export_pallas_bunting_preserves_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza pallasi','Schoeniclus pallasi',"Pallas's Bunting",'palbun','Emberizidae')

    def test_export_gray_bunting_preserves_facts_and_collector_identity(self):
        self._export_name_update_case('Emberiza variabilis','Schoeniclus variabilis','Gray Bunting','grybun','Emberizidae')

    def _export_name_update_case(self,source,target,common,code,family):
        inputs=self.inputs();extract=self.root/'extract';extract.mkdir()
        base=dict(scope='US-NC',manifest=inputs['manifest'],directory=str(extract),_deadline=time.monotonic()+60,reserve_free_bytes=0)
        result=geo.extract(base);aggregate=self.root/'aggregate';aggregate.mkdir()
        geo.aggregate.aggregate(dict(inputs,directory=str(aggregate),manifest=result['manifest'],taxonomy_profile=result['profile']))
        db=aggregate/'daily.sqlite'
        with sqlite3.connect(db) as c:c.execute("UPDATE ebd_taxon SET scientific_name=?,common_name=? WHERE taxon_key='T1'",(source,common))
        taxonomy=self.root/'reference.json';taxonomy.write_text(json.dumps([
            dict(sciName=target,comName=common,speciesCode=code,category='species',familySciName=family,taxonOrder=1),
            dict(sciName='Setophaga kirtlandii',comName="Kirtland's Warbler",speciesCode='kirwar',category='species',familySciName='Parulidae',taxonOrder=2)]))
        export=self.root/'export';export.mkdir();before=geo.p.checksum(db)
        result=geo.export(dict(base,directory=str(export),daily_database=str(db),extract_manifest=result['manifest'],taxonomy=str(taxonomy),first_year=2017,last_year=2025,photo_sources=[],shared_photo_db=str(self.root/'photos.sqlite')))
        self.assertEqual(geo.p.checksum(db),before)
        updates=json.loads(Path(result['taxonomy_name_updates']).read_text());self.assertEqual(updates[0]['species_code'],code);self.assertEqual(updates[0]['source_scientific_name'],source)
        catalog=json.loads(Path(result['photo_catalog']).read_text());bird=next(b for b in catalog['birds'] if b['id']==code)
        self.assertEqual(bird['scientificName'],target)
        with sqlite3.connect(result['shared_photo_queue']) as c:self.assertEqual(c.execute("SELECT count(*) FROM photo_quarter_jobs WHERE species_id=?",(code,)).fetchone()[0],4)

    def test_geography_to_collector(self):
        inputs=self.inputs()
        extract=self.root/'extract';extract.mkdir()
        base=dict(scope='US-NC',manifest=inputs['manifest'],directory=str(extract),_deadline=time.monotonic()+60,reserve_free_bytes=0)
        result=geo.extract(base)
        aggregate=self.root/'aggregate';aggregate.mkdir()
        config=dict(inputs,directory=str(aggregate),manifest=result['manifest'],taxonomy_profile=result['profile'])
        geo.aggregate.aggregate(config)
        taxonomy=self.root/'current.json';taxonomy.write_text(json.dumps([
            dict(sciName='Avis test',comName='Test bird',speciesCode='testbird',category='species',familySciName='Testidae',taxonOrder=1),
            dict(sciName='Setophaga kirtlandii',comName="Kirtland's Warbler",speciesCode='kirwar',category='species',familySciName='Parulidae',taxonOrder=2)]))
        export=self.root/'export';export.mkdir()
        photo_db=self.root/'shared-photos.sqlite'
        result=geo.export(dict(base,directory=str(export),daily_database=str(aggregate/'daily.sqlite'),extract_manifest=result['manifest'],taxonomy=str(taxonomy),first_year=2017,last_year=2025,photo_sources=[],shared_photo_db=str(photo_db)))
        self.assertEqual(result['species'],2)
        c=sqlite3.connect(result['shared_photo_queue'])
        self.assertEqual(c.execute('select count(*) from photo_quarter_jobs').fetchone()[0],8)
        self.assertGreater(result['places'],1)
        package=json.loads((Path(result['package'])/'package.json').read_text())
        self.assertEqual(package['schema'],'aviquiz-seasonal-package-v1')
        self.assertTrue((Path(result['package'])/'species.json').is_file())
        node=os.environ.get('AVIQUIZ_NODE') or shutil.which('node')
        if node:
            registry=self.root/'serving-release.json';objects=self.root/'objects'
            prepared=subprocess.run([node,str(HERE/'prepare-seasonal.mjs'),'--package',result['package'],'--objects',str(objects),'--registry',str(registry)],env={**os.environ,'AVIQUIZ_PYTHON':sys.executable},capture_output=True,text=True)
            self.assertEqual(prepared.returncode,0,prepared.stderr)
            manifest=json.loads(registry.read_text())
            self.assertEqual(manifest['schema'],'aviquiz-serving-release-v1')
            self.assertNotIn('catalog',manifest['packages'][0])
            verified=subprocess.run([node,str(HERE/'verify-seasonal.mjs'),str(registry),str(objects)],capture_output=True,text=True)
            self.assertEqual(verified.returncode,0,verified.stderr)
            self.assertTrue(json.loads(verified.stdout)['valid'])


    def test_cli_run_and_status(self):
        inputs=self.inputs()
        taxonomy=self.root/'taxonomy-current.json';taxonomy.write_text(json.dumps([
            dict(sciName='Avis test',comName='Test bird',speciesCode='testbird',category='species',familySciName='Testidae',taxonOrder=1),
            dict(sciName='Setophaga kirtlandii',comName="Kirtland's Warbler",speciesCode='kirwar',category='species',familySciName='Parulidae',taxonOrder=2)]))
        root=self.root/'jobs'; command=[sys.executable,str(HERE/'process-ebd.py'),'--root',str(root)]
        run=subprocess.run(command+['run','US-NC','--manifest',inputs['manifest'],'--taxonomy',str(taxonomy),'--photo-db',str(self.root/'shared-photos.sqlite'),'--disk-gib','1'],capture_output=True,text=True)
        self.assertEqual(run.returncode,0,run.stderr+' '+(root/'US-NC'/'state.json').read_text())
        status=subprocess.run(command+['status','US-NC'],capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(status.stdout)['status'],'completed')

    def test_concurrent_geographies_and_stop(self):
        inputs=self.inputs()
        taxonomy=self.root/'current.json';taxonomy.write_text('[]')
        root=self.root/'jobs'; command=[sys.executable,str(HERE/'process-ebd.py'),'--root',str(root)]
        options=['--manifest',inputs['manifest'],'--taxonomy',str(taxonomy),'--photo-db',str(self.root/'photos.sqlite'),'--disk-gib','1']
        try:
            for scope in ('US-NC','US-VA'):
                result=subprocess.run(command+['start',scope]+options,capture_output=True,text=True)
                self.assertEqual(result.returncode,0,result.stderr)
            duplicate=subprocess.run(command+['start','US-NC']+options,capture_output=True,text=True)
            self.assertNotEqual(duplicate.returncode,0)
            status=subprocess.run(command+['status','US-NC'],capture_output=True,text=True,check=True)
            self.assertEqual(json.loads(status.stdout)['status'],'running')
        finally:
            for scope in ('US-NC','US-VA'):
                subprocess.run(command+['stop',scope],capture_output=True,text=True)
            for _ in range(50):
                if all(not (root/scope/'state.json').exists() or json.loads((root/scope/'state.json').read_text()).get('status')!='running' for scope in ('US-NC','US-VA')):break
                time.sleep(.1)

if __name__=='__main__': unittest.main()
