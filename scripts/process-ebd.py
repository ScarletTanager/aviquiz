#!/usr/bin/env python3
"""Run bounded, independent offline EBD geography jobs."""
import argparse
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time
import traceback
import tempfile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('geo_data', HERE / 'ebd-geography-data.py')
data = importlib.util.module_from_spec(spec); spec.loader.exec_module(data)
ROOT = HERE.parents[2] / 'outputs' / 'ebd_jobs'
DEFAULT_MANIFEST = ROOT.parent / 'ebd_ingestion' / 'relSep2026-20261120-r2' / 'manifest.json'
DEFAULT_TAXONOMY = ROOT.parent / 'ebd_reference' / 'taxonomy-2026.json'
DEFAULT_PHOTO_DB = ROOT.parent / 'photo_metadata' / 'queue.sqlite'
GIB = 1024 ** 3

def write(path, obj):
    data.atomic(path, obj)

def state(job):
    try: return json.loads((job / 'state.json').read_text())
    except (FileNotFoundError, json.JSONDecodeError): return {}

def locked(job):
    job.mkdir(parents=True, exist_ok=True)
    handle = (job / 'job.lock').open('a+')
    try: fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: handle.close(); return None
    return handle

def resource_violations(observed,config):
    return [name for name,failed in [
        ('free_disk',observed['free_bytes']<config['reserve_free_bytes']),
        ('job_disk',observed['job_bytes']>config['disk_bytes']),
        ('runtime',observed['elapsed_seconds']>config['seconds']),
        ('memory',observed['rss_bytes'] is not None and observed['rss_bytes']>config['memory_bytes'])] if failed]


def worker(job):
    lock = locked(job)
    if lock is None: raise ValueError('This geography already has a running job')
    info = state(job); config = info['config']; started = time.time()
    for key in ('resource_limit','finished_at','error'):info.pop(key,None)
    info.update(status='running', pid=os.getpid(), started_at=started); write(job/'state.json', info)
    try:
        for stage in ('extract', 'aggregate', 'export'):
            if stage in info.get('completed', {}): continue
            operation = 'recover_extract' if stage == 'extract' and info.get('recovery_extract_directory') else stage
            folder = job / (operation + '-' + str(time.time_ns())); folder.mkdir()
            info.update(phase=operation, stage_directory=str(folder)); write(job/'state.json', info)
            settings = dict(config, directory=str(folder))
            if operation == 'recover_extract':
                settings.update(extract_directory=info['recovery_extract_directory'], recovery_manifest=str(job/(folder.name+'.manifest.json')))
            if stage == 'aggregate':
                settings.update(region=config['scope'], manifest=info['completed']['extract']['manifest'], taxonomy_profile=info['completed']['extract']['profile'], max_file_bytes=config['disk_bytes'], seconds=max(1, config['seconds']-(time.time()-started)))
            if stage == 'export':
                settings.update(daily_database=info['completed']['aggregate']['database'], extract_manifest=info['completed']['extract']['manifest'])
            stage_config = folder/'stage.json'; write(stage_config, settings)
            child = subprocess.Popen([sys.executable, __file__, '_stage', operation, str(stage_config)], start_new_session=True)
            def stop(signum, frame):
                os.killpg(child.pid, signal.SIGTERM)
                child.wait()
                raise KeyboardInterrupt()
            signal.signal(signal.SIGTERM, stop)
            try:
                while child.poll() is None:
                    rss = data.b.rss_for(child.pid)
                    observed=dict(free_bytes=shutil.disk_usage(job).free,job_bytes=data.b.directory_bytes(job),elapsed_seconds=time.time()-started,rss_bytes=rss)
                    violations=resource_violations(observed,config)
                    if violations:
                        info['resource_limit']=dict(code='AQ-EBD-001',violations=violations,observed=observed,limits={k:config[k] for k in ['reserve_free_bytes','disk_bytes','seconds','memory_bytes']})
                        write(folder/'resource-limit.json',info['resource_limit'])
                        raise RuntimeError('Resource limit reached: '+', '.join(violations)+'; see resource_limit measurements in status')
                    time.sleep(2)
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGTERM); child.wait()
            if child.returncode: raise RuntimeError(operation+' failed; inspect '+str(folder/'error.log'))
            result = json.loads((folder/'result.json').read_text())
            info.setdefault('completed', {})[stage] = result; write(job/'state.json', info)
        info.update(status='completed', phase='done', finished_at=time.time())
    except BaseException as error:
        info.update(status='stopped' if isinstance(error, KeyboardInterrupt) else 'failed', error=str(error), finished_at=time.time())
    finally:
        info.pop('pid', None); write(job/'state.json', info); lock.close()
    return info['status'] == 'completed'


def launch_worker(job, info, handle, root_lock, foreground=False):
    write(job/'state.json', info)
    handle.close()
    with (job/'worker.log').open('a') as log:
        child=subprocess.Popen([sys.executable,__file__,'_worker',str(job)],stdout=log,stderr=log,start_new_session=True)
    for _ in range(100):
        if state(job).get('status')=='running' or child.poll() is not None: break
        time.sleep(.05)
    root_lock.close()
    if child.poll() is not None: raise ValueError('Job failed to start; inspect '+str(job/'worker.log'))
    if foreground:
        try: return child.wait()
        except KeyboardInterrupt:
            child.terminate(); child.wait(); return 130
    print('Started',info['config']['scope'],'; status: '+str(job/'state.json')); return 0


def recover_job(args, root):
    job=root/args.scope
    if not (job/'state.json').is_file(): raise ValueError('No existing job to recover')
    with (root/'scheduler.lock').open('a+') as scheduler:
        fcntl.flock(scheduler,fcntl.LOCK_EX)
        handle=locked(job)
        if handle is None: raise ValueError('This geography already has a running job')
        try:
            old=state(job)
            if old.get('status') not in ('failed','stopped','interrupted','running') or old.get('phase') not in ('extract','recover_extract') or old.get('completed'):
                raise ValueError('Recovery requires a failed/interrupted extraction with no completed stages; use --resume for later stages')
            config=dict(old['config']);data.validate_scope(args.scope,config.get('parent'))
            if config['scope']!=args.scope: raise ValueError('Job scope does not match')
            original=Path(args.extract_dir or old.get('recovery_extract_directory') or old['stage_directory']).resolve()
            if original.parent!=job.resolve() or not original.is_dir(): raise ValueError('Extract directory must be a direct stage directory of this job')
            stage=data.load(original/'stage.json')
            if Path(stage['directory']).resolve()!=original: raise ValueError('Extract stage directory does not match its configuration')
            for key in ('scope','parent','manifest'):
                if stage.get(key)!=config.get(key): raise ValueError('Extract stage configuration does not match job: '+key)
            config['seconds']=args.hours*3600 if args.hours is not None else config['seconds']
            config['disk_bytes']=args.disk_gib*GIB if args.disk_gib is not None else config['disk_bytes']
            if not 3600<=config['seconds']<=72*3600 or not GIB<=config['disk_bytes']<=150*GIB: raise ValueError('Invalid recovery limits')
            config['reserve_free_bytes']=max(60*GIB,config.get('reserve_free_bytes',0))
            config['memory_bytes']=min(768*1024**2,config['memory_bytes'])
            active=reserved=0
            for other in root.iterdir():
                if not other.is_dir() or other==job: continue
                probe=locked(other)
                if probe: probe.close()
                else:
                    active+=1;reserved+=max(0,state(other).get('config',{}).get('disk_bytes',20*GIB)-data.b.directory_bytes(other))
            if active>=2: raise ValueError('At most two geography jobs may run at once')
            used=data.b.directory_bytes(job)
            if used>config['disk_bytes']: raise ValueError('Existing job exceeds recovery disk budget')
            if shutil.disk_usage(root).free<config['reserve_free_bytes']+reserved+max(0,config['disk_bytes']-used): raise ValueError('Insufficient free disk for recovery and 60 GiB safety margin')
            if args.check_only:
                # Keep the job lock, but let other jobs enter the scheduler while
                # this bounded read-only validation runs. No job state is changed.
                fcntl.flock(scheduler,fcntl.LOCK_UN)
                with tempfile.TemporaryDirectory(prefix='aviquiz-ebd-recovery-check-') as folder:
                    cfg=dict(config,directory=folder,extract_directory=str(original),_deadline=time.monotonic()+config['seconds'])
                    print(json.dumps(data.recover_extract(cfg,check_only=True),indent=2))
                return 0
            backup=job/('state-before-recovery-'+str(time.time_ns())+'.json');write(backup,old)
            info=dict(old,config=config,status='starting',recovery_extract_directory=str(original),recovery_state_backup=str(backup))
            info.pop('error',None);info.pop('pid',None)
            return launch_worker(job,info,handle,scheduler)
        finally:
            handle.close()

def cleanup_job(args, root):
    job=root/args.scope
    handle=locked(job)
    if handle is None: raise ValueError('This geography already has a running job')
    try:
        names={'sampling.tsv.gz','observations.tsv.gz','daily.sqlite','daily.partial.sqlite','reconciliation.private.sqlite'}
        names|={n+suffix for n in list(names) if n.endswith('.sqlite') for suffix in ('-wal','-shm','-journal')}
        info=state(job)
        if info.get('status') not in ('completed','cleaning','archived'): raise ValueError('Cleanup requires a completed, remotely verified job')
        package=Path(info['completed']['export']['package']).resolve()
        if package.parent.parent!=job.resolve() or not package.parent.name.startswith('export-'): raise ValueError('Package must remain within this job export')
        validation=data.packages.validate(package)
        receipt_path=args.receipt.resolve();receipt=data.load(receipt_path)
        manifest=package/'package.json';expected=data.load(manifest)
        if receipt.get('schema')!='aviquiz-ebd-package-archive-v1' or receipt.get('bucket')!='aviquiz-data' or receipt.get('geography')!=args.scope or receipt.get('revision')!=validation['revision'] or receipt.get('verification')!='download-sha256' or receipt.get('network')!='vpc-private': raise ValueError('Expected complete private-network remote-verification receipt for this package')
        files={**expected['files'],'package.json':dict(bytes=manifest.stat().st_size,sha256=data.p.checksum(manifest))}
        if receipt.get('files')!=files or not receipt.get('verifiedAt'): raise ValueError('Archive receipt does not match complete package files')
        if info.get('archive') and info['archive'].get('receipt_sha256')!=data.p.checksum(receipt_path): raise ValueError('Cleanup receipt changed; preserve original evidence')
        if info.get('status')=='archived': print(json.dumps({'scope':args.scope,'status':'archived','already_cleaned':True}));return 0
        if info.get('status')=='completed':
            candidates=[]
            for folder in sorted(job.iterdir()):
                if not folder.name.startswith(('extract-','recover_extract-','aggregate-')): continue
                if folder.name.endswith('.manifest.json') and folder.is_file() and not folder.is_symlink(): continue
                if folder.is_symlink() or not folder.is_dir(): raise ValueError('Unsafe stage directory during cleanup')
                for name in sorted(names):
                    file=folder/name
                    if file.is_symlink(): raise ValueError('Cleanup refuses symbolic links')
                    if file.exists():
                        if not file.is_file(): raise ValueError('Cleanup target is not a regular file')
                        candidates.append(dict(path=str(file.relative_to(job)),bytes=file.stat().st_size))
                temp=folder/'tmp'
                if temp.exists() and (temp.is_symlink() or not temp.is_dir() or any(temp.iterdir())): raise ValueError('Nonempty or unsafe stage tmp directory; inspect manually')
            info.update(status='cleaning',archive=dict(receipt=str(receipt_path),receipt_sha256=data.p.checksum(receipt_path),bucket=receipt['bucket'],revision=receipt['revision'],manifest_sha256=files['package.json']['sha256'],verified_at=receipt['verifiedAt'],candidates=candidates,deleted=[],started_at=time.time()))
            write(job/'state.json',info)
        archive=info['archive']
        for row in archive['candidates']:
            rel=Path(row['path']);file=job/rel
            if rel.name not in names or rel.is_absolute() or len(rel.parts)!=2 or '..' in rel.parts or not rel.parts[0].startswith(('extract-','recover_extract-','aggregate-')) or file.parent.is_symlink() or file.is_symlink() or file.resolve().parent.parent!=job.resolve(): raise ValueError('Unsafe cleanup inventory path')
            if file.exists():
                if not file.is_file() or file.stat().st_size!=row['bytes']: raise ValueError('Cleanup target changed')
                file.unlink()
            if row['path'] not in archive['deleted']:archive['deleted'].append(row['path']);write(job/'state.json',info)
        info.update(status='archived',phase='done');archive.update(finished_at=time.time(),deleted_bytes=sum(r['bytes'] for r in archive['candidates']))
        write(job/'state.json',info)
        print(json.dumps(dict(scope=args.scope,status='archived',deleted_bytes=archive['deleted_bytes'],package=str(package))))
        return 0
    finally: handle.close()

def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--root', type=Path, default=ROOT)
    sub=parser.add_subparsers(dest='command', required=True)
    for cmd in ('validate','activate'):
        q=sub.add_parser(cmd); q.add_argument('package',type=Path); q.add_argument('--target',type=Path,default=ROOT.parent/'ebd_active')
    q=sub.add_parser('assemble'); q.add_argument('package',type=Path);q.add_argument('--photo-db',type=Path,default=DEFAULT_PHOTO_DB);q.add_argument('--catalog',type=Path,action='append',default=[]);q.add_argument('--output',type=Path,required=True)
    q=sub.add_parser('convert'); q.add_argument('geography'); q.add_argument('--database',type=Path,required=True); q.add_argument('--report',type=Path,required=True); q.add_argument('--places',type=Path,required=True); q.add_argument('--taxonomy',type=Path,default=DEFAULT_TAXONOMY); q.add_argument('--photo-db',type=Path,default=DEFAULT_PHOTO_DB); q.add_argument('--output',type=Path,required=True); q.add_argument('--first-year',type=int); q.add_argument('--last-year',type=int)
    for cmd in ('start','run'):
        q=sub.add_parser(cmd); q.add_argument('scope'); q.add_argument('--parent'); q.add_argument('--manifest',type=Path,default=DEFAULT_MANIFEST); q.add_argument('--taxonomy',type=Path,default=DEFAULT_TAXONOMY); q.add_argument('--photo-db',type=Path,default=DEFAULT_PHOTO_DB); q.add_argument('--resume',action='store_true'); q.add_argument('--disk-gib',type=int); q.add_argument('--hours',type=int); q.add_argument('--first-year',type=int,default=2017); q.add_argument('--last-year',type=int,default=2025)
    q=sub.add_parser('recover',help='Validate/reuse an incomplete extraction, then run remaining stages');q.add_argument('scope');q.add_argument('--extract-dir',type=Path);q.add_argument('--check-only',action='store_true');q.add_argument('--hours',type=int);q.add_argument('--disk-gib',type=int)
    q=sub.add_parser('cleanup',help='Remove reproducible intermediates only after verified package archival');q.add_argument('scope');q.add_argument('--receipt',type=Path,required=True)
    for cmd in ('status','stop'):
        q=sub.add_parser(cmd); q.add_argument('scope',nargs='?' if cmd=='status' else None)
        if cmd=='status':q.add_argument('--short',action='store_true',help='Show only geography and top-level status in a compact table')
    q=sub.add_parser('_worker');q.add_argument('job',type=Path)
    q=sub.add_parser('_stage');q.add_argument('stage');q.add_argument('config',type=Path)
    args=parser.parse_args()
    if args.command == '_stage':
        cfg=json.loads(args.config.read_text());cfg['_deadline']=time.monotonic()+cfg['seconds']
        try:
            if args.stage=='aggregate': data.aggregate.aggregate(cfg); result={'database':str(Path(cfg['directory'])/'daily.sqlite')}
            else: result=getattr(data,args.stage)(cfg)
            write(Path(cfg['directory'])/'result.json',result)
        except Exception:
            (Path(cfg['directory'])/'error.log').write_text(traceback.format_exc()); return 1
        return 0
    if args.command in ('validate','activate'):
        package=args.package.resolve(); result=data.packages.validate(package);manifest=data.load(package/'package.json')
        if args.command=='activate':
            root=args.target.expanduser().resolve()
            if root==HERE.parent or HERE.parent in root.parents: raise ValueError('Activation target must be outside source repository')
            dest=root/manifest['geography'];dest.mkdir(parents=True,exist_ok=True)
            with (dest/'activation.lock').open('a+') as lock:
                fcntl.flock(lock,fcntl.LOCK_EX)
                import tempfile
                stage=Path(tempfile.mkdtemp(prefix='.activate-',dir=dest))
                try:
                    for name in [*manifest['files'],'package.json']: shutil.copyfile(package/name,stage/name)
                    data.packages.validate(stage)
                    write(dest/'active.json',{'revision':manifest['revision'],'path':str(stage)})
                except BaseException: shutil.rmtree(stage,ignore_errors=True);raise
            print(dest/'active.json')
        else: print(json.dumps(result))
        return 0
    if args.command=='assemble':
        print(json.dumps(data.packages.assemble(args.package,args.output,args.photo_db,args.catalog),indent=2));return 0
    if args.command=='convert':
        geography=data.validate_scope(args.geography)
        report=data.load(args.report)
        if report.get('schema')!='aviquiz-ebd-regional-aggregate-v1' or report.get('status')!='aggregated' or report.get('analysis_ready') is not True or report.get('region')!=geography: raise ValueError('Expected validated report matching geography')
        if args.database.stat().st_size!=report['daily_database_bytes'] or data.p.checksum(args.database)!=report['daily_database_sha256']: raise ValueError('Database does not match report')
        import sqlite3,zipfile
        with sqlite3.connect(args.database.resolve().as_uri()+'?mode=ro',uri=True) as c:
            first,last=c.execute('select min(observation_year),max(observation_year) from ebd_effort_day').fetchone()
        years=[args.first_year if args.first_year is not None else first,args.last_year if args.last_year is not None else last]
        if not all(type(y)==int for y in years) or not 1800<=years[0]<=years[1]<=9999 or years[1]-years[0]>1000: raise ValueError('Invalid year range')
        if zipfile.is_zipfile(args.places):
            with zipfile.ZipFile(args.places) as z:
                if z.getinfo('manifest.json').file_size>16*1024**2: raise ValueError('Place manifest too large')
                places=json.loads(z.read('manifest.json'))
        else: places=data.load(args.places)
        place_names=places.get('place_names',places.get('nodes',places.get('places',places))) if isinstance(places,dict) else places
        if isinstance(place_names,list):
            place_names={row['id']:row for row in place_names} if all(isinstance(row,dict) for row in place_names) else {row[0]:dict(id=row[0],name=row[1],kind='subnational1',parent=geography) for row in place_names}
        if not isinstance(place_names,dict): raise ValueError('Invalid place metadata')
        for ident,node in place_names.items():
            if not isinstance(node,dict): raise ValueError('Invalid place metadata row')
            node.setdefault('id',ident)
        extract={'release':report['release'],'place_names':place_names}
        out=args.output.resolve()
        if out.exists() or out==HERE.parent or HERE.parent in out.parents: raise ValueError('Use a new output directory outside the repository')
        out.parent.mkdir(parents=True,exist_ok=True)
        if shutil.disk_usage(out.parent).free<60*GIB: raise ValueError('60 GiB free reserve required')
        out.mkdir()
        cfg=dict(directory=str(out),daily_database=str(args.database.resolve()),place_metadata=extract,scope=geography,taxonomy=str(args.taxonomy.resolve()),photo_sources=[],shared_photo_db=str(args.photo_db.resolve()),first_year=years[0],last_year=years[1],reserve_free_bytes=60*GIB,_deadline=time.monotonic()+72*3600)
        result=data.export(cfg); result['validation']=data.packages.validate(result['package']);write(out/'conversion-result.json',result); print(json.dumps(result,indent=2))
        return 0
    if args.command=='_worker': return 0 if worker(args.job) else 1
    root=args.root.expanduser().resolve(); root.mkdir(parents=True,exist_ok=True)
    if root == HERE.parent or HERE.parent in root.parents:
        raise ValueError('Job output must be outside the source repository')
    if args.command=='status':
        if args.scope: data.validate_scope(args.scope,'US' if args.scope.startswith('L') else None)
        jobs=[root/args.scope] if args.scope else sorted(x for x in root.iterdir() if x.is_dir())
        summaries=[]
        for job in jobs:
            info=state(job)
            if not info: continue
            if info.get('status')=='running':
                handle=locked(job)
                if handle: info['status']='interrupted';handle.close()
            if args.short:
                summaries.append((info.get('config',{}).get('scope',job.name),info.get('status','unknown')))
                continue
            folder=info.get('stage_directory')
            if folder:
                for filename in ('progress.json','manifest.json'):
                    try: info['progress']=json.loads((Path(folder)/filename).read_text());break
                    except (FileNotFoundError,json.JSONDecodeError): pass
            print(json.dumps(info,indent=2))
        if args.short:
            width=max([len('GEOGRAPHY')]+[len(scope) for scope,_ in summaries])
            print(f"{'GEOGRAPHY':<{width}}  STATUS")
            for scope,status in summaries:print(f'{scope:<{width}}  {status}')
        return 0
    if args.command=='cleanup':
        data.validate_scope(args.scope)
        return cleanup_job(args,root)
    if args.command=='recover':
        data.validate_scope(args.scope,'US' if args.scope.startswith('L') else None)
        return recover_job(args,root)
    data.validate_scope(args.scope,getattr(args,'parent',None) or ('US' if args.scope.startswith('L') else None))
    job=root/args.scope
    if args.command=='stop':
        info=state(job); handle=locked(job)
        if handle: handle.close(); raise ValueError('No job is running')
        os.kill(info['pid'],signal.SIGTERM); print('Stop requested'); return 0
    data.validate_scope(args.scope,args.parent)
    root_lock=(root/'scheduler.lock').open('a+');fcntl.flock(root_lock,fcntl.LOCK_EX)
    handle=locked(job)
    if not handle: raise ValueError('This geography already has a running job')
    active=0; reserved=0
    for other in root.iterdir():
        if other.is_dir() and other!=job:
            probe=locked(other)
            if probe: probe.close()
            else:
                active+=1
                reserved+=max(0,state(other).get('config',{}).get('disk_bytes',20*GIB)-data.b.directory_bytes(other))
    if active>=2: raise ValueError('At most two geography jobs may run at once')
    if not 1800<=args.first_year<=args.last_year or args.last_year-args.first_year>1000: raise ValueError('Invalid limits or year range')
    old=state(job)
    if args.resume:
        if old.get('archive') or old.get('status') in ('archived','cleaning'): raise ValueError('Job intermediates have been archived or cleanup is in progress; the retained package is ready for assembly. Retry cleanup with its original receipt if needed; use a new root to reprocess, not --resume.')
        if not old or old.get('status')=='completed': raise ValueError('No interrupted job to resume')
        info=dict(old,config=dict(old['config']));info.pop('error',None)
        if args.disk_gib is not None: info['config']['disk_bytes']=args.disk_gib*GIB
        if args.hours is not None: info['config']['seconds']=args.hours*3600
        completed=info.get('completed',{})
        if 'extract' in completed:
            manifest=data.load(completed['extract']['manifest'])
            for item in manifest['partitions']:
                for kind in ('sampling','observations'):
                    entry=item['files'][kind]; path=Path(completed['extract']['manifest']).parent/entry['path']
                    if not path.is_file() or data.p.checksum(path)!=entry['sha256']: raise ValueError('Completed extract changed; start a new job in another root')
        if 'aggregate' in completed:
            db=Path(completed['aggregate']['database']); report=data.load(db.parent/'analysis-report.json')
            if not db.is_file() or data.p.checksum(db)!=report['daily_database_sha256']: raise ValueError('Completed aggregation changed; start a new job in another root')
    else:
        if old: raise ValueError('Job exists; choose --resume or a different --root')
        if not args.manifest or not args.taxonomy: raise ValueError('--manifest and --taxonomy are required')
        if not args.manifest.is_file() or not args.taxonomy.is_file(): raise ValueError('Manifest and taxonomy must be existing files')
        config=dict(scope=args.scope,parent=args.parent,manifest=str(args.manifest.resolve()),taxonomy=str(args.taxonomy.resolve()),shared_photo_db=str(args.photo_db.resolve()),first_year=args.first_year,last_year=args.last_year,photo_sources=[],seconds=(args.hours if args.hours is not None else 24)*3600,disk_bytes=(args.disk_gib if args.disk_gib is not None else 20)*GIB,memory_bytes=768*1024**2,reserve_free_bytes=60*GIB)
        info=dict(config=config,status='starting',completed={})
    config=info['config']
    if not GIB<=config['disk_bytes']<=150*GIB or not 3600<=config['seconds']<=72*3600: raise ValueError('Invalid limits or year range')
    config['reserve_free_bytes']=max(60*GIB,config.get('reserve_free_bytes',0))
    used=data.b.directory_bytes(job)
    if used>config['disk_bytes']: raise ValueError('Existing job exceeds disk budget; increase --disk-gib before resuming')
    if shutil.disk_usage(root).free < config['reserve_free_bytes']+reserved+max(0,config['disk_bytes']-used): raise ValueError('Insufficient free disk for reserved jobs and 60 GiB safety margin')
    return launch_worker(job,info,handle,root_lock,foreground=args.command=='run')

if __name__=='__main__':
    try: sys.exit(main())
    except (ValueError, OSError) as exc: print('Error:',exc,file=sys.stderr);sys.exit(1)
