#!/usr/bin/env python3
"""Standalone, serial public-catalog collector. No LLM, credential handling, or photo downloads."""
import argparse
import contextlib
import datetime
import email.utils
import fcntl
import hashlib
import importlib.util
import json
import os
import pathlib
import re
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.parse

spec = importlib.util.spec_from_file_location('seasonal', pathlib.Path(__file__).with_name('seasonal-photo-metadata.py'))
seasonal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seasonal)
HOST = 'media.ebird.org'
COOLDOWN = 1800
LOGIN_URL = 'https://media.ebird.org/catalog'
SIGN_IN_REQUIRED = re.compile(r'sign[ -]?in\s+to\s+filter\s+by\s+date', re.I)


SERVER_ERROR = re.compile(r"^\s*(?:(?:the )?service (?:is )?(?:temporarily )?unavailable|(?:an? )?error (?:has )?occurred|(?:an? )?error (?:loading|fetching) (?:the )?(?:results|media|catalog)|something went wrong|(?:we (?:are|are currently) )?(?:unable|failed) to load (?:the )?(?:results|media|catalog)|internal server error)\b", re.I | re.M)


class CatalogTemporarilyUnavailable(ValueError):
    def __init__(self, status=None, delay=COOLDOWN):
        super().__init__('Catalog service unavailable; result metadata was not accepted')
        self.status=status
        self.delay=delay


def navigation_context_lost(error):
    # Classify the observed Playwright error locally; never log arbitrary browser
    # messages, which could contain account or redirect details.
    return 'execution context was destroyed' in str(error).lower()


def browser_failure_details(error):
    return dict(code='AQ-COLLECT-004',error_kind=type(error).__name__,
                reason='Catalog navigation replaced the page context before metadata could be read.' if navigation_context_lost(error)
                else 'Browser automation failed; see the protected collector log for the traceback.')


class CatalogSignInRequired(ValueError):
    pass
EXTRACT = r"""() => ({catalogUrl: location.href, title: document.title,
 text: document.body.innerText.slice(0, 15000),
 loading: [...document.querySelectorAll('[aria-busy="true"], [role="progressbar"]')].some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'),
 photoCount: (() => {const text=[...document.querySelectorAll('a')].find(a=>a.textContent.startsWith('Remove media type filter'))?.textContent;const n=text?.match(/filter\s*([\d,]+)/);return n ? Number(n[1].replaceAll(',','')) : null;})(),
 rows: [...document.querySelectorAll('ol.ResultsList > li')].slice(0, 100).map(li => ({
 name: li.querySelector('.Species-common')?.textContent?.trim(),
 scientificName: li.querySelector('.Species-sci')?.textContent?.trim(),
 speciesUrl: li.querySelector('.speciesNameOnCard a')?.href,
 source: li.querySelector('a[href^="https://macaulaylibrary.org/asset/"]')?.href?.split('?')[0],
 url: li.querySelector('.ResultsList-media img')?.getAttribute('src'),
 photographer: li.querySelector('.userDateLoc > div')?.textContent?.trim(),
 observedAt: li.querySelector('time')?.getAttribute('datetime'),
 checklist: li.querySelector('a[href^="https://ebird.org/checklist/S"]')?.href?.split('?')[0]
 }))})"""


def atomic(path, value):
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    temp.replace(path)


def init(c):
    seasonal.init(c)
    c.executescript('''CREATE TABLE IF NOT EXISTS browser_photo_control (
      id INTEGER PRIMARY KEY CHECK(id=1), last_request REAL NOT NULL DEFAULT 0,
      retry_at REAL NOT NULL DEFAULT 0, challenges INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO browser_photo_control(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS browser_photo_attempts (
      species TEXT NOT NULL, quarter INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(species,quarter));''')
    c.commit()


def retry_after(value, now):
    try:
        return max(0, float(value))
    except (ValueError, TypeError):
        try:
            return max(0, email.utils.parsedate_to_datetime(value).timestamp() - now)
        except (ValueError, TypeError, OverflowError):
            return 0


def challenge(text):
    return bool(re.search(r'anubis|captcha|making sure you.{0,20}not a bot|verify you are human|challenge-platform|access denied', text, re.I))


EMPTY_RESULT = re.compile(r'^\s*(?:0\s+(?:matching\s+)?results?(?:\s+found)?|no\s+(?:matching\s+)?results?(?:\s+found)?|no\s+media\s+found)\s*(?:[.!]|$)', re.I | re.M)


def sign_in_required(snapshot):
    return bool(SIGN_IN_REQUIRED.search(snapshot.get('text', '')))


def empty_catalog(snapshot):
    # The photo-type facet badge is sometimes absent. The explicit results
    # message can confirm emptiness without it, but contradictory counts,
    # rendered rows, active loading indicators or challenges cannot.
    return (not snapshot.get('rows') and not snapshot.get('loading', False)
            and snapshot.get('photoCount') in (None, 0)
            and not challenge(snapshot.get('title', '') + '\n' + snapshot.get('text', ''))
            and bool(EMPTY_RESULT.search(snapshot.get('text', ''))))


def payload(snapshot, job, c):
    if snapshot['catalogUrl'] != job['url']:
        raise ValueError('Catalog navigation did not reach the requested filters')
    if SERVER_ERROR.search(snapshot.get('text','')):
        raise CatalogTemporarilyUnavailable()
    if sign_in_required(snapshot):
        raise CatalogSignInRequired('Date filtering requires sign-in; run scripts/collect-photos login, then restart collection')
    if 'Media Search' not in snapshot['title']:
        raise ValueError('Unexpected catalog title')
    bird = json.loads(c.execute('select bird from species where id=?', (job['species'],)).fetchone()[0])
    rows = [r for r in snapshot['rows'] if seasonal.identity_matches(bird,r)]
    result = dict(catalogUrl=snapshot['catalogUrl'], rows=rows)
    if not rows:
        # A loading page or changed markup is never evidence of zero coverage.
        if empty_catalog(snapshot):
            result['emptyVerified'] = True
        else:
            raise ValueError('No catalog rows and no verified empty-result message; catalog needs review' if not snapshot['rows'] else 'No exact species rows; catalog needs review')
    # Validate every retained row before writing evidence or touching the queue.
    seasonal.validate(result, c)
    return result


def diagnostic_rows(snapshot):
    # Public photo metadata only; avoid HTML, challenge URLs, oversized inline data.
    fields=('name','scientificName','speciesUrl','source','url','photographer','observedAt','checklist')
    rows=[]
    for row in snapshot.get('rows', [])[:100]:
        clean={}
        for key in fields:
            value=row.get(key)
            if key=='url' and isinstance(value,str) and value.startswith('data:'):
                value='[inline image placeholder]'
            clean[key]=value[:2048] if isinstance(value,str) else None
        rows.append(clean)
    return rows


def record_challenge(c, now):
    with c:
        c.execute('update browser_photo_control set challenges=challenges+1,retry_at=?,blocked=(challenges+1>=2) where id=1', (now + COOLDOWN,))


def record_failure(c, job):
    with c:
        c.execute('insert into browser_photo_attempts values(?,?,1) on conflict(species,quarter) do update set failures=failures+1', (job['species'], job['quarter']))
        n = c.execute('select failures from browser_photo_attempts where species=? and quarter=?', (job['species'], job['quarter'])).fetchone()[0]
        if n >= 3:
            c.execute("update photo_quarter_jobs set state='needs_review' where species_id=? and quarter=?", (job['species'], job['quarter']))
    return n


def control_path(db):
    # AF_UNIX has a short path limit on macOS; user-only directory, fixed DB identity.
    folder = pathlib.Path('/tmp') / ('aviquiz-photo-' + str(os.getuid()))
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink() or folder.stat().st_uid != os.getuid():
        raise RuntimeError('Unsafe control directory')
    folder.chmod(0o700)
    return folder / (hashlib.sha256(str(db.resolve()).encode()).hexdigest()[:24] + '.sock')


def send_control(db, command):
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(2)
        s.connect(str(control_path(db)))
        s.sendall(command.encode())
        return json.loads(s.recv(4096).decode())


def checkpoint(db):
    if not db.exists():
        return {}
    c = sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    try:
        count = c.execute('select count(distinct species_id),count(*) from photo_assets where observed_on is not null').fetchone()
        jobs = seasonal.plan(c, 1)
        result = dict(species_with_dated_photos=count[0], dated_photos=count[1], next_job=jobs[0] if jobs else None)
        if c.execute("select 1 from sqlite_master where name='browser_photo_control'").fetchone():
            result['access'] = dict(c.execute('select retry_at,challenges,blocked from browser_photo_control where id=1').fetchone())
        return result
    except sqlite3.OperationalError:
        return dict(note='Seasonal queue has not been initialized')
    finally:
        c.close()


class Runner:
    def __init__(self, args, c, server):
        self.args, self.c, self.server = args, c, server
        self.stopping = False
        self.requests = 0
        self.browser_failures = 0
        self.data_failure = None
        self.state = dict(pid=os.getpid(), running=True, phase='starting', requests=0,
                          manual_verification=getattr(args, 'manual_verification', False), mode='collection')

    def report(self, phase, **fields):
        if phase in ('collecting','saved'):
            for key in ('reason','code','error_kind','http_status','attempt','failures','verification','navigation_timed_out','next_request_at'):
                self.state.pop(key,None)
        if phase == 'saved':
            # Recovery limits consecutive failures, not the lifetime of a run.
            self.browser_failures = 0
        self.state.update(phase=phase, requests=self.requests, updated=time.time(), **fields)
        atomic(self.args.output / 'collector-status.json', self.state)
        print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(), **self.state)), flush=True)

    def snapshot(self, page):
        # Retry only DOM reads during a navigation, never HTTP navigation or a
        # challenge interaction. A persistent failure still reaches bounded
        # browser recovery. No queue result is created from a failed read.
        for attempt in range(3):
            try:
                return page.evaluate(EXTRACT)
            except Exception as error:
                if not navigation_context_lost(error) or self.stopping or attempt == 2:
                    raise
                self.report('waiting_for_catalog_navigation',**browser_failure_details(error))
                page.wait_for_timeout(250)

    def recover_browser(self, error):
        self.browser_failures += 1
        if self.browser_failures >= 3:
            return False
        self.report('recovering_browser',attempt=self.browser_failures,**browser_failure_details(error))
        return True

    def poll(self):
        try:
            client, _ = self.server.accept()
        except BlockingIOError:
            return
        with client:
            try:
                client.settimeout(1)
                if client.recv(64) == b'stop':
                    self.stopping = True
                client.sendall(json.dumps(dict(self.state, stopping=self.stopping)).encode())
            except OSError:
                pass

    def wait(self, until):
        while not self.stopping and time.time() < until:
            time.sleep(min(0.25, max(0, until - time.time())))

    def observe_response(self, response):
        # Inspect only first-party data-response status, never bodies, cookies,
        # request headers or URLs in logs. Image/font failures are not catalog data.
        try:
            host=urllib.parse.urlsplit(response.url).hostname or ''
            first_party=host=='ebird.org' or host.endswith('.ebird.org') or host=='macaulaylibrary.org' or host.endswith('.macaulaylibrary.org')
            if first_party and response.request.resource_type in ('xhr','fetch') and (response.status==429 or response.status>=500):
                delay=COOLDOWN
                try:delay=max(COOLDOWN,retry_after(response.headers.get('retry-after'),time.time()))
                except Exception:pass  # The failed status remains evidence even if headers disappear.
                self.data_failure=CatalogTemporarilyUnavailable(response.status,delay)
        except Exception:
            # A response destroyed during navigation supplies no new evidence.
            pass

    def guard_catalog(self, snapshot):
        if self.data_failure:raise self.data_failure
        if SERVER_ERROR.search(snapshot.get('text','')):raise CatalogTemporarilyUnavailable()

    def unavailable(self, job, error):
        with self.c:
            self.c.execute('update browser_photo_control set retry_at=? where id=1',(time.time()+max(COOLDOWN,error.delay),))
        n=record_failure(self.c,job)
        self.report('rate_limited' if error.status==429 else 'server_error',code='AQ-COLLECT-003',http_status=error.status,failures=n,
                    reason='Catalog service/data request failed; no photo or empty-result evidence saved. Backoff applies.')

    def handle_challenge(self, page, job):
        record_challenge(self.c, time.time())
        if not getattr(self.args, 'manual_verification', False):
            self.report('challenge', url=job['url'], reason='Thirty-minute cooldown; one retry only')
            return False
        self.report('waiting_for_verification', url=job['url'],
                    reason='Complete verification in the open browser. Collection resumes when the requested catalog is visible.')
        # Observe only. Never click a challenge, reload it, or navigate while waiting.
        previous = None
        next_report = 0
        while not self.stopping:
            if page.is_closed():
                self.report('verification_browser_closed', reason='Browser closed; checkpoint preserved')
                self.stopping = True
                return False
            try:
                snapshot = self.snapshot(page)
                details = dict(state='challenge_visible', catalog_matches=snapshot.get('catalogUrl') == job['url'],
                               catalog_title='Media Search' in snapshot.get('title', ''),
                               rows=len(snapshot.get('rows', [])), photo_count=snapshot.get('photoCount'), loading=bool(snapshot.get('loading')), empty_message=bool(EMPTY_RESULT.search(snapshot.get('text', ''))))
                if not challenge(snapshot['title'] + '\n' + snapshot['text']):
                    try:
                        self.guard_catalog(snapshot)
                        payload(snapshot, job, self.c)
                    except CatalogTemporarilyUnavailable as exc:
                        self.unavailable(job,exc)
                        return False
                    except CatalogSignInRequired:
                        self.stopping = True
                        self.report('sign_in_required', reason='Date filtering requires sign-in. Run scripts/collect-photos login, then restart collection.')
                        return False
                    except ValueError as exc:
                        # No page text, challenge URLs, cookies or browser credentials.
                        details.update(state='catalog_validation_failed', reason=str(exc))
                        if details != previous:
                            atomic(self.args.output / 'verification-diagnostic.json', dict(
                                species=job['species'], quarter=job['quarter'], requested_catalog=job['url'],
                                verification=details, rows=diagnostic_rows(snapshot)))
                        raise
                    # Clear only this browser's access state after verified catalog
                    # access, never the independent HTTP-worker host blocks.
                    with self.c:
                        self.c.execute('update browser_photo_control set challenges=0,blocked=0,retry_at=0,last_request=? where id=1', (time.time(),))
                        self.c.execute('insert into events values(?,?,?,?,?)', (time.time(), job['species'], HOST, 'manual_verification_catalog_available', None))
                    self.report('verification_complete', reason='Requested catalog available; resuming', verification=dict(state='validated', catalog_matches=True, catalog_title=True, rows=len(snapshot.get('rows', []))))
                    return True
            except Exception as exc:
                # Navigation during human verification can briefly destroy the DOM.
                if not isinstance(exc, ValueError):
                    details = dict(state='navigation_or_dom_unavailable', reason=type(exc).__name__)
            if details != previous or time.time() >= next_report:
                self.report('waiting_for_catalog_validation' if details['state']=='catalog_validation_failed' else 'waiting_for_verification', verification=details, reason='Catalog visible but metadata validation failed; see verification.reason and verification-diagnostic.json.' if details['state']=='catalog_validation_failed' else 'Complete verification in the open browser. Collection resumes when the requested catalog is visible.')
                previous = details
                next_report = time.time() + 30
            page.wait_for_timeout(1000)
        return False

    def collect(self, page):
        manual_recovery = getattr(self.args, 'manual_verification', False)
        if hasattr(page,'on'):page.on('response',self.observe_response)
        while not self.stopping and (not self.args.max_requests or self.requests < self.args.max_requests):
            host = self.c.execute('select * from browser_photo_control where id=1').fetchone()
            # Explicit manual restart allows one visit for the owner to verify
            # access. Persist the block until a catalog is actually validated.
            recovering = manual_recovery and host['challenges'] > 0
            manual_recovery = False
            if host['blocked'] and not recovering:
                self.report('blocked', reason='Repeated browser challenge; explicit owner review required')
                return
            jobs = seasonal.plan(self.c, 1)
            if not jobs:
                self.report('finished', reason='No pending quarter jobs; inspect coverage for partial or review gaps')
                return
            job = jobs[0]
            until = max(0 if recovering else host['retry_at'], host['last_request'] + self.args.interval)
            if until > time.time():
                self.report('waiting', next_request_at=until)
                self.wait(until)
            if self.stopping:
                return
            self.requests += 1
            with self.c:
                self.c.execute('update browser_photo_control set last_request=? where id=1', (time.time(),))
            self.report('collecting', species=job['species'], quarter=job['quarter'], url=job['url'])
            self.data_failure = None
            response = None
            navigation_error = False
            try:
                response = page.goto(job['url'], wait_until='domcontentloaded', timeout=45000)
            except Exception:
                # Timeouts can leave a fully loaded page. Inspect it before retrying.
                navigation_error = True
            status = response.status if response else None
            if status == 429 or (status is not None and status >= 500):
                delay = max(COOLDOWN, retry_after(response.headers.get('retry-after'), time.time()))
                with self.c:
                    self.c.execute('update browser_photo_control set retry_at=? where id=1', (time.time() + delay,))
                n = record_failure(self.c, job)
                self.report('rate_limited' if status == 429 else 'server_error', http_status=status, failures=n)
                continue
            if status == 403:
                if not self.handle_challenge(page, job):
                    continue
                # The human verified a subsequent catalog; do not count the
                # original challenge response again after successful validation.
                status = None
            snapshot = self.snapshot(page)
            if sign_in_required(snapshot) and status != 429 and not (status is not None and status >= 500):
                self.report('sign_in_required', reason='Date filtering requires sign-in. Run scripts/collect-photos login, then restart collection.')
                return
            if challenge(snapshot['title'] + '\n' + snapshot['text']) or status == 403:
                if not self.handle_challenge(page, job):
                    continue
                snapshot = self.snapshot(page)
            try:
                # Wait for rendered rows or an explicit empty state, not network-idle.
                page.wait_for_function(r"""() => document.querySelector('ol.ResultsList li time') || /no (matching )?results|no media found|\b0\s+(matching\s+)?results?(\s+found)?\b/i.test(document.body.innerText)""", timeout=20000)
                snapshot = self.snapshot(page)
                if challenge(snapshot['title'] + '\n' + snapshot['text']):
                    if not self.handle_challenge(page, job):
                        continue
                    snapshot = self.snapshot(page)
                self.guard_catalog(snapshot)
                evidence = payload(snapshot, job, self.c)
                atomic(self.args.output / (job['species'] + '-q' + str(job['quarter']) + '.json'), evidence)
                result = seasonal.ingest(self.c, evidence)
                with self.c:
                    if recovering:
                        self.c.execute('update browser_photo_control set challenges=0,blocked=0,retry_at=0 where id=1')
                        self.c.execute('insert into events values(?,?,?,?,?)', (time.time(), job['species'], HOST, 'manual_verification_catalog_available', None))
                    else:
                        self.c.execute('update browser_photo_control set retry_at=0 where id=1')
                report = seasonal.export(self.c, self.args.output)
                self.report('saved', result=result, coverage=report)
            except Exception as exc:
                if isinstance(exc,CatalogTemporarilyUnavailable):
                    self.unavailable(job,exc)
                    continue
                latest = self.snapshot(page)
                try:self.guard_catalog(latest)
                except CatalogTemporarilyUnavailable as error:
                    self.unavailable(job,error)
                    continue
                if isinstance(exc, CatalogSignInRequired) or sign_in_required(latest):
                    self.report('sign_in_required', reason='Date filtering requires sign-in. Run scripts/collect-photos login, then restart collection.')
                    return
                if challenge(latest['title'] + '\n' + latest['text']):
                    if self.handle_challenge(page, job):
                        # Save the now-verified page without another navigation.
                        snapshot=self.snapshot(page)
                        self.guard_catalog(snapshot)
                        evidence = payload(snapshot, job, self.c)
                        atomic(self.args.output / (job['species'] + '-q' + str(job['quarter']) + '.json'), evidence)
                        result = seasonal.ingest(self.c, evidence)
                        self.report('saved', result=result, coverage=seasonal.export(self.c, self.args.output))
                    continue
                if isinstance(exc, ValueError):
                    atomic(self.args.output / 'verification-diagnostic.json', dict(
                        species=job['species'], quarter=job['quarter'], requested_catalog=job['url'],
                        verification=dict(state='catalog_validation_failed', reason=str(exc)), rows=diagnostic_rows(latest)))
                n = record_failure(self.c, job)
                self.report('needs_review' if n >= 3 else 'retry_pending', failures=n,
                            reason=str(exc) if isinstance(exc, ValueError) else type(exc).__name__, navigation_timed_out=navigation_error)


def run(args):
    args.output.mkdir(parents=True, exist_ok=True)
    args.output.chmod(0o700)
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with open(str(args.db) + '.lock', 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('Another worker holds this queue')
        c = seasonal.worker.connect(args.db)
        init(c)
        if args.seed:
            seasonal.seed(c, args.seed)
        sockpath = control_path(args.db)
        sockpath.unlink(missing_ok=True)  # Only after acquiring the queue lock.
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(sockpath))
            os.chmod(sockpath, 0o600)
            server.listen(4)
            server.setblocking(False)
            runner = Runner(args, c, server)
            controller_done = threading.Event()
            def control_loop():
                while not controller_done.is_set():
                    runner.poll()
                    controller_done.wait(0.1)
            controller = threading.Thread(target=control_loop, daemon=True)
            controller.start()
            def halt(*_):
                runner.stopping = True
            signal.signal(signal.SIGTERM, halt)
            signal.signal(signal.SIGINT, halt)
            try:
                from playwright.sync_api import sync_playwright
                while True:
                    try:
                        with sync_playwright() as pw:
                            # Dedicated profile only. No personal browser cookies, stealth, or UA overrides.
                            with pw.chromium.launch_persistent_context(str(args.output / 'browser-profile'), headless=not args.visible, accept_downloads=False) as browser:
                                page = browser.pages[0] if browser.pages else browser.new_page()
                                # Metadata only. Avoid fetching full-resolution image/audio/video files.
                                if not args.manual_verification:
                                    page.route('**/*', lambda route: route.abort() if route.request.resource_type in ('image', 'media', 'font') else route.continue_())
                                runner.collect(page)
                        break
                    except Exception as error:
                        if runner.stopping:
                            break
                        if not runner.recover_browser(error):
                            raise
                        runner.wait(time.time() + 60)
                        if runner.stopping:
                            break
            except Exception as exc:
                runner.report('error', attempt=runner.browser_failures, **browser_failure_details(exc))
                raise
            finally:
                phase = runner.state['phase'] if runner.state['phase'] in ('blocked', 'finished', 'error', 'sign_in_required') else 'stopped'
                runner.state['running'] = False
                runner.report(phase)
                controller_done.set()
                controller.join(timeout=2)
                seasonal.export(c, args.output)
                c.close()
                sockpath.unlink(missing_ok=True)


@contextlib.contextmanager
def login_context(args):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        with pw.chromium.launch_persistent_context(str(args.output / 'browser-profile'), headless=False, accept_downloads=False, handle_sigint=False, handle_sigterm=False, handle_sighup=False) as browser:
            yield browser


def login(args, *, context_factory=login_context):
    """Human-only browser session. No SQLite connection, catalog parser or queue writes."""
    args.output.mkdir(parents=True, exist_ok=True)
    args.output.chmod(0o700)
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with open(str(args.db) + '.lock', 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('Stop the collector before opening its login browser; this queue is already in use')
        sockpath = control_path(args.db)
        sockpath.unlink(missing_ok=True)
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(str(sockpath));os.chmod(sockpath,0o600);server.listen(4);server.setblocking(False)
            runner=Runner(args,None,server);runner.state['mode']='login'
            done=threading.Event()
            def control_loop():
                while not done.is_set():runner.poll();done.wait(.1)
            controller=threading.Thread(target=control_loop,daemon=True);controller.start()
            def halt(*_):runner.stopping=True
            previous={sig:signal.signal(sig,halt) for sig in (signal.SIGTERM,signal.SIGINT)}
            runner.report('login_browser_open', reason='Sign in manually in the dedicated browser, then close all its windows or press Ctrl-C. No collection is running.')
            try:
                with context_factory(args) as browser:
                    page=browser.pages[0] if browser.pages else browser.new_page()
                    try:page.goto(LOGIN_URL,wait_until='domcontentloaded',timeout=45000)
                    except Exception:
                        runner.report('login_navigation_unavailable',reason='Initial catalog navigation did not finish; the browser stays open for manual use. No automatic retries.')
                    while not runner.stopping and browser.pages:
                        try:browser.pages[0].wait_for_timeout(250)
                        except Exception:
                            # Sign-in may replace a tab or close an authentication popup.
                            # Keep any remaining browser tabs available to the owner.
                            if not browser.pages:break
            except Exception as exc:
                if not runner.stopping:
                    runner.report('login_browser_error',code='AQ-COLLECT-001',error_kind=type(exc).__name__,reason='Login browser could not remain open; no collection was attempted.')
                    raise SystemExit('Login browser failed; no collection was attempted. Close any other browser using this dedicated profile before retrying.') from None
            finally:
                runner.state['running']=False
                if runner.state['phase']=='login_browser_error':runner.report('login_browser_error')
                else:runner.report('login_browser_closed',reason='Login browser closed. Start collection separately when ready.')
                done.set();controller.join(timeout=2)
                for sig,handler in previous.items():signal.signal(sig,handler)
                sockpath.unlink(missing_ok=True)


def launch_login(args, *, command=None):
    # Keep browser/driver out of the terminal's signal group. Ctrl-C goes to
    # this small foreground controller, which requests a graceful browser close.
    command=command or [sys.executable,str(pathlib.Path(__file__).resolve()),'_login','--db',str(args.db),'--output',str(args.output)]
    child=subprocess.Popen(command,stdin=subprocess.DEVNULL,start_new_session=True)
    try:return child.wait()
    except KeyboardInterrupt:
        print('Closing login browser normally; saved profile and queue are preserved.',flush=True)
        # Signal only this helper, never an unrelated collector at the same socket.
        if child.poll() is None:child.terminate()
        try:child.wait(timeout=30)
        except subprocess.TimeoutExpired:
            child.terminate();child.wait(timeout=10)
        return 0


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('command', choices=['run', 'start', 'stop', 'status', 'login', 'audit', '_login'])
    p.add_argument('--db', type=pathlib.Path, default=seasonal.worker.DEFAULT)
    p.add_argument('--output', type=pathlib.Path)
    p.add_argument('--seed', type=pathlib.Path, help='Optional catalog for a new queue')
    p.add_argument('--interval', type=float, default=35, help='Seconds between navigations; minimum 30')
    p.add_argument('--max-requests', type=int, default=0, help='0 runs until pending jobs finish or collection blocks')
    p.add_argument('--visible', action='store_true', help='Show the dedicated browser instead of headless mode')
    p.add_argument('--manual-verification', action='store_true', help='Show browser and wait for human challenge completion; never solves challenges automatically')
    p.add_argument('--retry-gaps',action='store_true',help='Audit: requeue selected incomplete quarters; no collection starts')
    p.add_argument('--species',action='append',help='Audit: restrict to species code; repeatable')
    p.add_argument('--quarter',type=int,action='append',choices=range(1,5),help='Audit: restrict to quarter; repeatable')
    p.add_argument('--states',help='Audit: comma-separated job states')
    p.add_argument('--checked-since',help='Audit: last-checked ISO date/time; UTC unless offset supplied')
    p.add_argument('--limit',type=int,help='Audit: maximum retry candidates to requeue')
    p.add_argument('--show',type=int,default=20,help='Audit: maximum gap details displayed; does not limit requeueing')
    args = p.parse_args()
    if args.manual_verification:
        args.visible = True
    args.db = args.db.resolve()
    args.output = (args.output or args.db.parent / 'seasonal').resolve()
    if args.interval < 30 or args.max_requests < 0:
        p.error('Interval must be at least 30 seconds and max-requests nonnegative')
    if args.command=='audit':
        spec=importlib.util.spec_from_file_location('photo_audit',pathlib.Path(__file__).with_name('photo-catalog-audit.py'))
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        try:
            result=module.audit(args.db,retry=args.retry_gaps,species=args.species,quarters=args.quarter,
                                states=[s.strip() for s in args.states.split(',')] if args.states else None,since=args.checked_since,limit=args.limit,show=args.show)
            print(json.dumps(result,indent=2))
        except (ValueError,OSError,sqlite3.Error) as exc:
            reason=str(exc) if isinstance(exc,module.AuditInputError) else 'Database/schema or filesystem operation failed; check path and permissions'
            print(json.dumps(dict(code='AQ-COLLECT-002',operation='photo.audit_requeue' if args.retry_gaps else 'photo.audit',reason=reason,error_kind=type(exc).__name__,sqlite_code=getattr(exc,'sqlite_errorname',None))),file=sys.stderr)
            raise SystemExit(1) from None
        return
    if args.retry_gaps or args.species or args.quarter or args.states or args.checked_since or args.limit or args.show!=20:
        p.error('Audit filters and --retry-gaps require the audit command')
    if args.command in ('stop', 'status'):

        try:
            print(json.dumps(dict(send_control(args.db, args.command), checkpoint=checkpoint(args.db)), indent=2))
        except (OSError, ValueError):
            path = args.output / 'collector-status.json'
            state = json.loads(path.read_text()) if path.exists() else {}
            print(json.dumps(dict(state, running=False, note='No responding collector', checkpoint=checkpoint(args.db)), indent=2))
        return
    if args.command == '_login':
        login(args)
        return
    if args.command == 'login':
        raise SystemExit(launch_login(args))
    if args.command == 'run':
        run(args)
        return
    try:
        live=send_control(args.db, 'status')
        if live.get('mode')=='login':
            raise SystemExit('Login browser is open; close it before starting collection')
        print(json.dumps(live, indent=2))
        return
    except (OSError, ValueError):
        pass
    args.output.mkdir(parents=True, exist_ok=True)
    args.output.chmod(0o700)
    command = [sys.executable, str(pathlib.Path(__file__).resolve()), 'run', '--db', str(args.db), '--output', str(args.output), '--interval', str(args.interval), '--max-requests', str(args.max_requests)]
    if args.seed:
        command += ['--seed', str(args.seed.resolve())]
    if args.visible:
        command.append('--visible')
    if args.manual_verification:
        command.append('--manual-verification')
    with open(args.output / 'collector.log', 'a') as log:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    for _ in range(100):
        if process.poll() is not None:
            raise SystemExit('Collector exited; inspect ' + str(args.output / 'collector.log'))
        try:
            print(json.dumps(send_control(args.db, 'status'), indent=2))
            return
        except (OSError, ValueError):
            time.sleep(0.1)
    raise SystemExit('Startup unconfirmed; inspect status/log before starting another collector')


if __name__ == '__main__':
    os.umask(0o077)
    main()
