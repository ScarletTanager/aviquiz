"""Offline stages for the standalone geography pipeline. No network or app writes."""
import datetime
import gzip
import hashlib
import importlib.util
import json
import pathlib
import re
import shutil
import sqlite3
import time

HERE=pathlib.Path(__file__).resolve().parent
def module(name,file):
 spec=importlib.util.spec_from_file_location(name,HERE/file);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
aggregate=module('geo_aggregate','ebd-aggregate-region.py');p=aggregate.p;b=p.benchmark
seasonal=module('geo_photos','seasonal-photo-metadata.py')
packages=module('seasonal_packages','seasonal-package.py')
GIB=1024**3
# Reviewed one-to-one nomenclature changes, not splits/lumps or common-name guesses.
SOURCE_NAME_UPDATES={
 'Emberiza aureola':dict(scientific_name='Schoeniclus aureolus',species_code='yebbun',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Emberiza chrysophrys':dict(scientific_name='Schoeniclus chrysophrys',species_code='yebbun1',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Emberiza pallasi':dict(scientific_name='Schoeniclus pallasi',species_code='palbun',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Emberiza variabilis':dict(scientific_name='Schoeniclus variabilis',species_code='grybun',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Emberiza rustica':dict(scientific_name='Schoeniclus rusticus',species_code='rusbun',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Troglodytes pacificus':dict(scientific_name='Nannus pacificus',species_code='pacwre1',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/'),
 'Emberiza pusilla':dict(scientific_name='Schoeniclus pusillus',species_code='litbun',
   authority='https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/')
}

def reference_taxon(scientific,by_sci):
 if scientific in by_sci:return by_sci[scientific]
 update=SOURCE_NAME_UPDATES.get(scientific)
 if not update:return None
 target=by_sci.get(update['scientific_name'])
 return target if target and target.get('speciesCode')==update['species_code'] else None


def atomic(path,value):
 path=pathlib.Path(path);temp=path.with_suffix(path.suffix+'.tmp');temp.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n');temp.replace(path)

def load(path):return json.loads(pathlib.Path(path).read_text())

def validate_scope(scope,parent=None):
 if re.fullmatch(r'L\d+',scope):
  if not parent or not re.fullmatch(r'[A-Z]{2}(?:-[A-Z0-9]{1,12}){0,2}',parent):raise ValueError('A hotspot needs --parent with a country/region code')
 elif not re.fullmatch(r'[A-Z]{2}(?:-[A-Z0-9]{1,12}){0,2}',scope):raise ValueError('Use an eBird country, subregion, county, or public hotspot code')
 return scope

def tick(config,phase,**metrics):
 if time.monotonic()>config['_deadline']:raise b.LimitReached('Job runtime limit reached')
 if shutil.disk_usage(config['directory']).free<config['reserve_free_bytes']:raise b.LimitReached('Free disk reserve reached')
 if config.get('memory_bytes') and b.peak_rss()>config['memory_bytes']:raise b.LimitReached('Job memory limit reached')
 now=time.monotonic()
 if now-config.get('_progress_at',0)>2:
  config['_progress_at']=now;atomic(pathlib.Path(config['directory'])/'progress.json',dict(phase=phase,updated_at=p.stamp(),**metrics))

def checksum(file,config):
 digest=hashlib.sha256();done=0
 with pathlib.Path(file).open('rb') as stream:
  while block:=stream.read(4*1024*1024):
   digest.update(block);done+=len(block);tick(config,'verifying_source',source=pathlib.Path(file).name,bytes_read=done)
 return digest.hexdigest()

def checked_source(root,item,kind,config):
 source=aggregate.safe_path(root,item['files'][kind]['path']);expected=item['files'][kind]
 if source.stat().st_size!=expected['bytes'] or checksum(source,config)!=expected['sha256']:raise ValueError('Source partition checksum mismatch')
 return source

def source_plan(config):
 scope=config['scope'];container=config.get('parent') or scope
 if config.get('manifest'):
  manifest=load(config['manifest']);root=pathlib.Path(config['manifest']).resolve().parent
  if manifest.get('status')!='partitioned' or manifest.get('schema')!='aviquiz-ebd-partitions-v1':raise ValueError('A completed paired partition manifest is required')
  selected=[e for e in manifest['partitions'] if e['region']==container or container.startswith(e['region']+'-') or e['region'].startswith(container+'-')]
  if not selected:raise ValueError('No source partition covers this geography')
  return manifest,root,selected
 return {'release':config['release'],'partitions':[]},None,[None]

def extract(config):
 out=pathlib.Path(config['directory']);scope=config['scope'];manifest,root,selected=source_plan(config)
 entry=dict(region=scope,name=scope,rows={},files={});taxa={};parents={};names={};counts={};taxon_rows={}
 archive_hashes={};original_sources={}
 def remember(row):
  key=row['TAXON CONCEPT ID'];value=[row['CATEGORY'],row['SCIENTIFIC NAME'],row['COMMON NAME']]
  if not key:raise ValueError('Missing source taxon identifier')
  if value[0]=='species':parents[key]=value
  if aggregate.in_scope(row,scope):
   if key in taxa and taxa[key]!=value:raise ValueError('Conflicting source taxonomy identity')
   taxa[key]=value
   taxon_rows[key]=taxon_rows.get(key,0)+1
 def place_names(row):
  country,state,county=row['COUNTRY CODE'],row['STATE CODE'],row['COUNTY CODE']
  names.setdefault(country,dict(id=country,name=row.get('COUNTRY') or country,kind='country',parent='world'))
  if state and not state.endswith('-'):names.setdefault(state,dict(id=state,name=row.get('STATE') or state,kind='subnational1',parent=country))
  if county and not county.endswith('-') and not county.endswith('-000'):names.setdefault(county,dict(id=county,name=row.get('COUNTY') or county,kind='subnational2',parent=state or country))
  if row['LOCALITY TYPE']=='H':
   ident=row['LOCALITY ID'];parent=county if county in names else state if state in names else country
   names.setdefault(ident,dict(id=ident,name=row.get('LOCALITY') or ident,kind='hotspot',parent=parent))
 for kind in ['sampling','observations']:
  output=out/(kind+'.tsv.gz');scanned=retained=0
  with output.open('wb') as raw,gzip.GzipFile(fileobj=raw,mode='wb',mtime=0) as target:
   target.write(('\t'.join(p.PROJECTION[kind])+'\n').encode())
   for item in selected:
    source=checked_source(root,item,kind,config) if item else pathlib.Path(config[kind])
    before=p.identity(source);original_sources[str(source)]=before
    if item is None:archive_hashes[kind]=checksum(source,config)
    with b.source(source) as (stream,metadata,compressed):
     header,_=b.fields(stream)
     if not set(p.PROJECTION[kind])<=set(header):raise ValueError('Missing required EBD '+kind+' fields')
     for row in b.records(stream,header,config['_deadline']):
      scanned+=1
      if kind=='observations':remember(row)
      if aggregate.in_scope(row,scope):
       day=datetime.date.fromisoformat(row['OBSERVATION DATE'])
       if day.isoformat()!=row['OBSERVATION DATE'] or day.year<1800:raise ValueError('Invalid observation date')
       if not row['SAMPLING EVENT IDENTIFIER'] or not row['LOCALITY ID']:raise ValueError('Missing event or locality')
       target.write(('\t'.join(row[k] for k in p.PROJECTION[kind])+'\n').encode());retained+=1
       if kind=='sampling':place_names(row)
      if scanned%10000==0:tick(config,'extracting_'+kind,rows_scanned=scanned,rows_retained=retained,compressed_bytes=compressed.tell() if compressed else None,source=source.name)
    if before!=p.identity(source):raise ValueError('Source changed while reading')
  entry['rows'][kind]=retained;entry['files'][kind]=dict(path=output.name,bytes=output.stat().st_size,sha256=checksum(output,config))
  counts[kind]=dict(scanned=scanned,retained=retained)
 return finish_extract(config,entry,taxa,parents,names,counts,taxon_rows,archive_hashes)

def required_species(taxa):
 return {v[1] for v in taxa.values() if v[0] in ('species','issf','form','intergrade') and not aggregate.taxon_exclusion(v[0],v[1])}

def exclusions(taxa,taxon_rows):
 return [dict(taxon_key=key,category=value[0],scientific_name=value[1],common_name=value[2],rows=taxon_rows.get(key,0),reason=reason)
         for key,value in sorted(taxa.items()) if (reason:=aggregate.taxon_exclusion(value[0],value[1]))]

def finish_extract(config,entry,taxa,parents,names,counts,taxon_rows,archive_hashes=None,manifest_path=None):
 out=pathlib.Path(config['directory']);scope=config['scope'];manifest,root,selected=source_plan(config)
 if not entry['rows']['sampling']:raise ValueError('No sampling events found for requested scope')
 excluded=exclusions(taxa,taxon_rows);atomic(out/'taxonomy-exclusions.json',dict(policy=aggregate.TAXONOMY_POLICY,taxa=excluded))
 required=required_species(taxa)
 species={v[1] for v in parents.values() if v[0]=='species'};provenance=[]
 if required-species and root:
  for other in manifest['partitions']:
   if other in selected:continue
   source=checked_source(root,other,'observations',config);found=False;rows=0
   with b.source(source) as (stream,_,_):
    header,_=b.fields(stream)
    for row in b.records(stream,header,config['_deadline']):
     rows+=1
     if row['CATEGORY']=='species' and row['SCIENTIFIC NAME'] in required-species:
      parents[row['TAXON CONCEPT ID']]=[row['CATEGORY'],row['SCIENTIFIC NAME'],row['COMMON NAME']];species.add(row['SCIENTIFIC NAME']);found=True
     if rows%10000==0:tick(config,'resolving_source_taxonomy',source=other['region'],rows_scanned=rows,unresolved_species=len(required-species))
     if not required-species:break
   if found:provenance.append(dict(region=other['region'],source_sha256=other['files']['observations']['sha256']))
   if not required-species:break
 if required-species:
  atomic(out/'taxonomy-unresolved.json',sorted(required-species));raise ValueError('Source species parents unresolved; see taxonomy-unresolved.json')
 own_species={k for k,v in taxa.items() if v[0]=='species'}
 own_names={taxa[k][1] for k in own_species}
 external={k:v for k,v in parents.items() if k not in own_species and v[1] in required-own_names}
 profile=dict(rows=entry['rows']['observations'],observation_source_sha256=entry['files']['observations']['sha256'],taxa=taxa,external_species_parents=external,parent_provenances=provenance,taxon_exclusions=excluded,taxonomy_policy=aggregate.TAXONOMY_POLICY)
 aggregate.taxonomy(profile) # Ambiguous or missing named species remain fatal.
 foreign=[e for e in manifest['partitions'] if not (e['region']==scope or e['region'].startswith(scope+'-'))]
 # Foreign references remain immutable inputs, never duplicated geographic extracts.
 # safe_path requires a common source root. References are expressed relative to
 # the original manifest root in a separate provenance manifest, not path escapes.
 generated=dict(schema='aviquiz-ebd-partitions-v1',status='partitioned',release=manifest['release'],partitions=[entry],scope=scope,source_counts=counts,place_names=names,taxon_exclusions=excluded)
 if root:
  generated['foreign_manifest']=str(pathlib.Path(config['manifest']).resolve())
  # Aggregator accepts explicitly verified immutable foreign references below.
  generated['foreign_partitions']=foreign
 else:
  source=pathlib.Path(config['sampling']);generated['external_sampling']=dict(path=str(source.resolve()),bytes=source.stat().st_size,sha256=archive_hashes['sampling'])
  if external:profile['parent_archive_provenance']=dict(path=str(pathlib.Path(config['observations']).resolve()),bytes=pathlib.Path(config['observations']).stat().st_size,sha256=archive_hashes['observations'])
 manifest_path=pathlib.Path(manifest_path) if manifest_path else out/'manifest.json'
 atomic(out/'taxonomy-profile.json',profile);atomic(manifest_path,generated)
 return dict(manifest=str(manifest_path),profile=str(out/'taxonomy-profile.json'),counts=counts,taxonomy_exclusions=str(out/'taxonomy-exclusions.json'))

def recover_extract(config, check_only=False):
    """Verify a legacy extract against its source without copying either TSV."""
    out = pathlib.Path(config['directory'])
    original = pathlib.Path(config['extract_directory']).resolve()
    stage = load(original / 'stage.json')
    for key in ('scope', 'parent', 'manifest'):
        if stage.get(key) != config.get(key):
            raise ValueError('Extract stage configuration does not match job: ' + key)
    manifest_file = pathlib.Path(config['manifest'])
    manifest_before = p.identity(manifest_file)
    manifest, root, selected = source_plan(config)
    if root is None:
        raise ValueError('Recovery requires the original completed partition manifest')
    entry = dict(region=config['scope'], name=config['scope'], rows={}, files={})
    taxa, parents, names, counts, taxon_rows, validations = {}, {}, {}, {}, {}, {}
    scope = config['scope']
    for kind in ('sampling', 'observations'):
        projected = p.PROJECTION[kind]
        expected = hashlib.sha256(('\t'.join(projected) + '\n').encode())
        scanned = retained = 0
        for item in selected:
            source = checked_source(root, item, kind, config)
            before = p.identity(source)
            source_rows = 0
            with b.source(source) as (stream, _, _):
                header, _ = b.fields(stream)
                if not set(projected) <= set(header):
                    raise ValueError('Missing source projection fields')
                for row in b.records(stream, header, config['_deadline']):
                    source_rows += 1
                    scanned += 1
                    if kind == 'observations' and row['CATEGORY'] == 'species':
                        parents[row['TAXON CONCEPT ID']] = [row['CATEGORY'], row['SCIENTIFIC NAME'], row['COMMON NAME']]
                    if aggregate.in_scope(row, scope):
                        retained += 1
                        expected.update(('\t'.join(row[k] for k in projected) + '\n').encode())
                    if scanned % 10000 == 0:
                        tick(config, 'validating_recovery_source', kind=kind, rows_scanned=scanned, rows_retained=retained)
            if source_rows != item['rows'][kind] or before != p.identity(source):
                raise ValueError('Recovery source row count or identity changed')
        file = original / (kind + '.tsv.gz')
        if file.resolve().parent != original:
            raise ValueError('Recovered projection must remain inside its extract directory')
        before = p.identity(file)
        actual = hashlib.sha256(('\t'.join(projected) + '\n').encode())
        rows = 0
        with b.source(file) as (stream, _, _):
            header, _ = b.fields(stream)
            if header != projected:
                raise ValueError('Recovered projection header does not match')
            for row in b.records(stream, header, config['_deadline']):
                rows += 1
                if not aggregate.in_scope(row, scope):
                    raise ValueError('Recovered projection contains out-of-scope rows')
                day = datetime.date.fromisoformat(row['OBSERVATION DATE'])
                if day.isoformat() != row['OBSERVATION DATE'] or day.year < 1800:
                    raise ValueError('Invalid recovered observation date')
                if not row['SAMPLING EVENT IDENTIFIER'] or not row['LOCALITY ID']:
                    raise ValueError('Missing recovered event or locality')
                actual.update(('\t'.join(row[k] for k in projected) + '\n').encode())
                if kind == 'observations':
                    key = row['TAXON CONCEPT ID']
                    value = [row['CATEGORY'], row['SCIENTIFIC NAME'], row['COMMON NAME']]
                    if not key or key in taxa and taxa[key] != value:
                        raise ValueError('Conflicting or missing recovered taxonomy identity')
                    taxa[key] = value
                    taxon_rows[key] = taxon_rows.get(key, 0) + 1
                else:
                    country, state, county = row['COUNTRY CODE'], row['STATE CODE'], row['COUNTY CODE']
                    names.setdefault(country, dict(id=country, name=country, kind='country', parent='world'))
                    if state and not state.endswith('-'):
                        names.setdefault(state, dict(id=state, name=state, kind='subnational1', parent=country))
                    if county and not county.endswith('-') and not county.endswith('-000'):
                        names.setdefault(county, dict(id=county, name=county, kind='subnational2', parent=state or country))
                    if row['LOCALITY TYPE'] == 'H':
                        ident = row['LOCALITY ID']
                        names.setdefault(ident, dict(id=ident, name=ident, kind='hotspot', parent=county if county in names else state if state in names else country))
                if rows % 10000 == 0:
                    tick(config, 'validating_recovered_extract', kind=kind, rows_scanned=rows, expected_rows=retained)
        if rows != retained or actual.digest() != expected.digest():
            raise ValueError('Recovered projection is incomplete or differs from source: ' + kind)
        sha256 = checksum(file, config)
        if before != p.identity(file):
            raise ValueError('Recovered projection changed during validation')
        entry['rows'][kind] = rows
        # Manifest is written at the job root, so existing immutable files remain
        # inside its allowed path root without copying, linking or modifying them.
        entry['files'][kind] = dict(path=str(file.relative_to(original.parent)), bytes=file.stat().st_size, sha256=sha256)
        counts[kind] = dict(scanned=scanned, retained=retained)
        validations[kind] = dict(rows=rows, projection_sha256=actual.hexdigest(), compressed_sha256=sha256)
    if not entry['rows']['sampling'] or manifest_before != p.identity(manifest_file):
        raise ValueError('Empty sampling projection or changed input manifest')
    excluded = exclusions(taxa, taxon_rows)
    missing = sorted(required_species(taxa) - {v[1] for v in parents.values() if v[0] == 'species'})
    report = dict(schema='aviquiz-ebd-extract-recovery-v1', extracts_validated=True,
                  extract_directory=str(original), projections=validations,
                  taxon_exclusions=excluded, named_parents_to_resolve=missing)
    if check_only:
        return report
    manifest_path = pathlib.Path(config['recovery_manifest']).resolve()
    if manifest_path.parent != original.parent or manifest_path.exists():
        raise ValueError('Use a new recovery manifest at the job root')
    atomic(out / 'recovery-validation.json', report)
    result = finish_extract(config, entry, taxa, parents, names, counts, taxon_rows, manifest_path=manifest_path)
    result.update(recovered_from=str(original), recovery_validation=str(out / 'recovery-validation.json'))
    return result

def export(config):
 out=pathlib.Path(config['directory']);database=pathlib.Path(config['daily_database']);extract_manifest=config.get('place_metadata') or load(config['extract_manifest']);geo=config['scope']
 taxonomy=load(config['taxonomy']);by_sci={t['sciName']:t for t in taxonomy if t.get('category','species')=='species'}
 if 'Nannus hiemalis' in by_sci:by_sci['Troglodytes hiemalis']=by_sci['Nannus hiemalis']
 refs={}
 for source in config.get('photo_sources',[]):
  if not pathlib.Path(source).exists():continue
  value=load(source)
  if 'birds' in value:value={bird['id']:bird.get('photos',[]) for bird in value['birds']}
  for ident,photos in value.items():refs.setdefault(ident,{}).update({str(photo['id']):photo for photo in photos})
 first,last=config['first_year'],config['last_year'];c=sqlite3.connect(database.as_uri()+'?mode=ro',uri=True)
 birds=[];keys={};unresolved=[];identities=set();name_updates=[]
 try:
  for key,sci,name in c.execute('select distinct t.taxon_key,t.scientific_name,t.common_name from ebd_taxon t join ebd_detection_day d using(taxon_key,taxonomy_version) where d.observation_year between ? and ? order by t.scientific_name',(first,last)):
   taxon=reference_taxon(sci,by_sci)
   if not taxon:unresolved.append(dict(source_taxon=key,scientific_name=sci,common_name=name));continue
   if taxon['speciesCode'] in identities:raise ValueError('Multiple source species map to the same current species: '+taxon['speciesCode'])
   identities.add(taxon['speciesCode'])
   if sci in SOURCE_NAME_UPDATES and taxon['sciName']!=sci:
    name_updates.append(dict(source_taxon=key,source_scientific_name=sci,current_scientific_name=taxon['sciName'],species_code=taxon['speciesCode'],authority=SOURCE_NAME_UPDATES[sci]['authority']))
   keys[key]=len(birds);ident=taxon['speciesCode'];birds.append(dict(id=ident,name=taxon['comName'],acceptedName=name,scientificName=taxon['sciName'],family=taxon['familySciName'],taxonOrder=taxon['taxonOrder'],photos=list(refs.get(ident,{}).values()),sites=[],worldLifer=False,colombiaLifer=False))
  atomic(out/'taxonomy-name-updates.json',name_updates)
  if unresolved:
   atomic(out/'taxonomy-unresolved.json',unresolved);raise ValueError('Current taxonomy mapping unresolved; see taxonomy-unresolved.json')
  serving=out/'serving';serving.mkdir();index={};chunks=[];chunk=bytearray();prefix=geo.lower()
  def flush():
   if not chunk:return
   name=f'{prefix}-{len(chunks):03}.bin';data=bytes(chunk);(serving/name).write_bytes(data);chunks.append(dict(key=name,bytes=len(data),sha256=hashlib.sha256(data).hexdigest()));chunk.clear()
  places=[]
  for number,(place,kind) in enumerate(c.execute('select place_id,kind from ebd_place order by place_id').fetchall()):
   effort={};detections={}
   for day,year in c.execute('select observation_date,observation_year from ebd_effort_day where place_id=? and observation_year between ? and ?',(place,first,last)):effort[day[5:]]=effort.get(day[5:],0)|(1<<(year-first))
   if not effort:continue
   for key,day,year in c.execute('select taxon_key,observation_date,observation_year from ebd_detection_day where place_id=? and observation_year between ? and ?',(place,first,last)):
    row=detections.setdefault(keys[key],{});row[day[5:]]=row.get(day[5:],0)|(1<<(year-first))
   raw=json.dumps(dict(e=[[day,format(mask,'x')] for day,mask in effort.items()],b={str(k):[[day,format(mask,'x')] for day,mask in values.items()] for k,values in detections.items()}),separators=(',',':')).encode();data=gzip.compress(raw,mtime=0)
   if len(chunk)+len(data)>4*1024*1024:flush()
   node=extract_manifest['place_names'].get(place,dict(id=place,name=place,kind='hotspot' if place.startswith('L') else 'region',parent=geo if place!=geo else None));places.append(node)
   index[place]=dict(chunk=len(chunks),offset=len(chunk),length=len(data),sha256=hashlib.sha256(data).hexdigest(),rawBytes=len(raw),kind=node['kind']);chunk.extend(data)
   tick(config,'exporting',places=number+1,species=len(birds))
  flush()
 finally:c.close()
 manifest=dict(schema='aviquiz-place-facts-v1',release=extract_manifest['release'],scope=geo,years=[first,last],year_encoding='hex-bitset-lsb-first',places=index,chunks=chunks)
 atomic(serving/'manifest.json',manifest);atomic(serving/'places.json',dict(nodes=places))
 order={}
 for taxon in taxonomy:
  family=taxon.get('familySciName')
  if family:order[family]=min(order.get(family,1e9),taxon['taxonOrder'])
 catalog=out/'photo-catalog.json';atomic(catalog,dict(birds=birds,familyOrder=order))
 atomic(serving/'species.json',dict(birds=birds,familyOrder=order))
 package_files={}
 for file in sorted(serving.iterdir()):
  if file.is_file(): package_files[file.name]=dict(bytes=file.stat().st_size,sha256=checksum(file,config))
 package=dict(schema='aviquiz-seasonal-package-v1',revision=hashlib.sha256(json.dumps(package_files,sort_keys=True).encode()).hexdigest(),geography=geo,release=extract_manifest['release'],years=[first,last],species_count=len(birds),place_count=len(places),files=package_files)
 atomic(serving/'package.json',package)
 shared=pathlib.Path(config['shared_photo_db']);shared.parent.mkdir(parents=True,exist_ok=True)
 connection=seasonal.worker.connect(shared);seasonal.init(connection);seasonal.seed(connection,catalog)
 photos=out/'photos';coverage=seasonal.export(connection,photos);connection.close()
 return dict(taxonomy_name_updates=str(out/'taxonomy-name-updates.json'),species=len(birds),places=len(places),serving_bytes=sum(x['bytes'] for x in chunks),package=str(serving),package_manifest=str(serving/'package.json'),photo_catalog=str(catalog),shared_photo_queue=str(shared),photo_output=str(photos),photo_coverage=coverage)
