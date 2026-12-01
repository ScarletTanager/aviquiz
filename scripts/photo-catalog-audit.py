"""Local quarter-coverage audit and explicit, locked retry preparation. No HTTP."""
import datetime
import fcntl
import json
import re
import sqlite3
import time
import uuid

class AuditInputError(ValueError):
    pass


STATES={'pending','partial','no_results','needs_review','complete','missing'}


def cutoff(value):
    if not value:return None
    try:stamp=datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
    except ValueError:raise AuditInputError('Use an ISO date/time for --checked-since') from None
    if stamp.tzinfo is None:stamp=stamp.replace(tzinfo=datetime.timezone.utc)
    return stamp.timestamp()


def audit(path, *, retry=False, species=None, quarters=None, states=None, since=None, limit=None, show=20):
    if not path.is_file():raise AuditInputError('Queue database does not exist')
    if limit is not None and limit<1 or show<0:raise AuditInputError('Use a positive limit and nonnegative show count')
    if states and not set(states)<=STATES:raise AuditInputError('Unknown quarter state')
    if quarters and not set(quarters)<={1,2,3,4}:raise AuditInputError('Quarter must be 1 through 4')
    if species and any(not re.fullmatch(r'[a-z0-9]{1,30}',s) for s in species):raise AuditInputError('Use species codes, not common names')
    after=cutoff(since);lock=None;c=None
    try:
        if retry:
            lock=open(str(path)+'.lock','a')
            try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:raise AuditInputError('Stop the collector/login browser before requeueing gaps') from None
        c=sqlite3.connect(path.resolve().as_uri()+('?mode=rw' if retry else '?mode=ro'),uri=True,timeout=5)
        c.row_factory=sqlite3.Row
        if not retry:c.execute('PRAGMA query_only=ON')
        c.execute('BEGIN IMMEDIATE' if retry else 'BEGIN')
        attempts={}
        if c.execute("SELECT 1 FROM sqlite_master WHERE name='browser_photo_attempts'").fetchone():
            attempts={(r['species'],r['quarter']):r['failures'] for r in c.execute('SELECT species,quarter,failures FROM browser_photo_attempts')}
        birds={}
        for r in c.execute('SELECT id,bird FROM species'):
            bird=json.loads(r['bird']);birds[r['id']]=dict(name=bird.get('name',r['id']),taxon_order=bird.get('taxonOrder',0))
        unknown=set(species or [])-birds.keys()
        if unknown:raise AuditInputError('Unknown species IDs: '+', '.join(sorted(unknown)))
        rows=c.execute('''WITH quarters(q) AS (VALUES(1),(2),(3),(4)), coverage AS (
          SELECT species_id,quarter,COUNT(*) n FROM photo_assets WHERE observed_on IS NOT NULL GROUP BY species_id,quarter)
          SELECT s.id species_id,q quarter,COALESCE(j.state,'missing') state,
          COALESCE(j.target_count,2) target,COALESCE(a.n,0) photos,j.last_checked
          FROM species s CROSS JOIN quarters LEFT JOIN photo_quarter_jobs j ON j.species_id=s.id AND j.quarter=q
          LEFT JOIN coverage a ON a.species_id=s.id AND a.quarter=q''').fetchall()
        gaps=[];by_state={};covered=0
        for row in rows:
            r=dict(row)
            if r['photos']>=r['target']:covered+=1;continue
            by_state[r['state']]=by_state.get(r['state'],0)+1
            r.update(name=birds[r['species_id']]['name'],failures=attempts.get((r['species_id'],r['quarter']),0),missing=r['target']-r['photos'])
            gaps.append(r)
        selected=[r for r in gaps if (not species or r['species_id'] in species) and (not quarters or r['quarter'] in quarters)
                  and (not states or r['state'] in states) and (after is None or r['last_checked'] is not None and r['last_checked']>=after)]
        selected.sort(key=lambda r:(birds[r['species_id']]['taxon_order'],r['species_id'],r['quarter']))
        candidates=[r for r in selected if r['state'] in {'partial','no_results','needs_review','complete','missing'} or r['state']=='pending' and r['failures']>0]
        batch=candidates[:limit] if limit else candidates
        now=time.time();run_id=uuid.uuid4().hex if retry and batch else None
        if retry and batch:
            c.execute('''CREATE TABLE IF NOT EXISTS photo_audit_requeues (
              run_id TEXT NOT NULL,species_id TEXT NOT NULL,quarter INTEGER NOT NULL,requeued_at REAL NOT NULL,
              previous_state TEXT NOT NULL,previous_failures INTEGER NOT NULL,photos INTEGER NOT NULL,target INTEGER NOT NULL,
              PRIMARY KEY(run_id,species_id,quarter))''')
            for r in batch:
                c.execute('''INSERT INTO photo_quarter_jobs(species_id,quarter,taxon_order,target_count,state)
                  VALUES (?,?,?,?,'pending') ON CONFLICT(species_id,quarter) DO UPDATE SET state='pending' ''',
                  (r['species_id'],r['quarter'],birds[r['species_id']]['taxon_order'],r['target']))
                if attempts:c.execute('DELETE FROM browser_photo_attempts WHERE species=? AND quarter=?',(r['species_id'],r['quarter']))
                c.execute('INSERT INTO photo_audit_requeues VALUES (?,?,?,?,?,?,?,?)',(run_id,r['species_id'],r['quarter'],now,r['state'],r['failures'],r['photos'],r['target']))
                c.execute('INSERT INTO events VALUES (?,?,?,?,?)',(now,r['species_id'],'media.ebird.org','audit_gap_requeued:q'+str(r['quarter']),None))
        result=dict(schema='aviquiz-photo-audit-v1',mode='requeue' if retry else 'read_only',run_id=run_id,species=len(birds),quarter_slots=len(rows),covered_quarters=covered,
                    gap_quarters=len(gaps),species_with_gaps=len({r['species_id'] for r in gaps}),gaps_by_state=by_state,
                    selected_gap_quarters=len(selected),retry_candidates=len(candidates),batch_candidates=len(batch),requeued=len(batch) if retry else 0,
                    show=show,gaps=selected[:show],details_omitted=max(0,len(selected)-show),
                    generated_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
        c.commit();return result
    except BaseException:
        if c:c.rollback()
        raise
    finally:
        if c:c.close()
        if lock:lock.close()
