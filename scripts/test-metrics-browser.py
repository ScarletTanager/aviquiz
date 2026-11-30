#!/usr/bin/env python3
"""Local HTTPS consent, tracking and report UI. No captures or real provider calls."""
import json,os,subprocess,tempfile,time,urllib.parse,urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parent.parent
with tempfile.TemporaryFile(mode='w+') as log:
 process=subprocess.Popen([os.environ.get('AVIQUIZ_NODE','node'),str(ROOT/'scripts/session-browser-fixture.mjs'),'--metrics'],cwd=ROOT,stdout=log,stderr=log,text=True)
 try:
  deadline=time.monotonic()+25
  while True:
   log.seek(0);first=log.readline()
   if first.startswith('{') and json.loads(first).get('fixtureReady'):break
   assert process.poll() is None and time.monotonic()<deadline,'Fixture unavailable'
   time.sleep(.05)
  meta=json.loads(first);site=meta['origin'];origin='http://127.0.0.1:'+str(meta['port']);host=urllib.parse.urlparse(site).netloc
  def control(path):
   with urllib.request.urlopen(origin+path) as r:return json.load(r)
  with sync_playwright() as p:
   browser=p.chromium.launch(headless=True)
   for lang in ['en','es-CO']:
    context=browser.new_context(ignore_https_errors=True,viewport={'width':390,'height':844})
    context.add_cookies([dict(name='aviquiz-language',value=lang,url=site)])
    # Only the old statistics choice exists: analytics must reprompt and preserve it.
    context.add_init_script("if(location.origin==="+json.dumps(site)+"&&!localStorage.getItem('aviquiz:site-consent:v2'))localStorage.setItem('aviquiz:statistics-consent:v1','allow')")
    sent=[];errors=[];fail_chart=[False]
    def route(r):
     u=urllib.parse.urlparse(r.request.url)
     if u.netloc=='login.fixture.test':
      if u.path=='/logout':r.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(site+'/')+')</script>');return
      callback=control('/__fixture/authorize?'+u.query)['callback'];r.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(callback)+')</script>');return
     if r.request.resource_type=='image':r.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#abc"/></svg>');return
     if u.netloc!=host:r.abort();return
     if u.path=='/chart.mjs' and fail_chart[0]:r.abort();return
     if u.path=='/api/metrics/collect':sent.append({'body':json.loads(r.request.post_data),'headers':r.request.all_headers()})
     r.continue_()
    context.route('**/*',route);context.on('page',lambda pg:pg.on('pageerror',lambda e:errors.append(str(e))))
    page=context.new_page();page.set_default_timeout(20000)
    page.goto(site+'/explore',wait_until='domcontentloaded');page.locator('#statistics-consent').wait_for(state='visible')
    assert page.locator('#consent-statistics').is_checked() and not page.locator('#consent-analytics').is_checked()
    assert not sent
    page.locator('#consent-statistics').uncheck();page.locator('#consent-analytics').check();page.locator('#statistics-allow').click()
    page.wait_for_function("localStorage.getItem('aviquiz:metrics-visitor:v1')!==null")
    page.goto(site+'/quiz',wait_until='domcontentloaded');assert not page.locator('#statistics-consent').is_visible()
    assert page.evaluate("localStorage.getItem('aviquiz:statistics-consent:v1')")=='decline'
    page.locator('#setup').wait_for(state='visible');page.wait_for_timeout(500);page.locator('#count').fill('1');page.locator('#start').click();page.locator('#question-image').wait_for(state='visible')
    assert page.locator('#check').is_disabled();page.locator('#answer').fill('x');assert page.locator('#check').is_enabled()
    page.locator('#answer').fill('');assert page.locator('#check').is_disabled()
    page.locator('#reveal').click();page.locator('#next').click();page.locator('#results').wait_for(state='visible')
    page.wait_for_timeout(5000)
    assert sent and any(e['type']=='quiz.started' for s in sent for e in s['body']['events'])
    assert any(e['type']=='question.practiced' for s in sent for e in s['body']['events'])
    assert all('cookie' not in s['headers'] and 'authorization' not in s['headers'] for s in sent)
    keys=json.dumps([s['body'] for s in sent]);assert not any(k in keys for k in ['email','correct','answer','statisticsOwner'])
    other=context.new_page();other.set_default_timeout(20000);other.goto(site+'/',wait_until='domcontentloaded')
    assert page.evaluate("localStorage.getItem('aviquiz:metrics-visitor:v1')")==other.evaluate("localStorage.getItem('aviquiz:metrics-visitor:v1')")
    assert not other.locator('#metrics-link').is_visible()
    response=other.goto(site+'/metrics',wait_until='domcontentloaded');assert response.status==401;assert not other.locator('#metrics-content').is_visible()
    control('/__fixture/person?id=a');other.locator('#navigation-toggle').click();other.locator('#account-action').click();other.wait_for_function("document.querySelector('#account-status').textContent.includes('a@example.org')")
    other.locator('#navigation-toggle').click();other.locator('#metrics-link').wait_for(state='visible');other.locator('#metrics-link').click();other.wait_for_function("document.querySelector('#metrics-link').getAttribute('href')==='/metrics'");other.wait_for_function("document.querySelectorAll('#metrics-cards>div').length===6&&document.querySelectorAll('#metrics-rows tr').length===30")
    assert other.locator('#metrics-cards>div').count()==6 and other.locator('#metrics-rows tr').count()==30
    other.wait_for_function("async()=>!!(await import('/chart.mjs')).Chart.getChart(document.querySelector('#metrics-practice'))")
    other.set_viewport_size({'width':1280,'height':900});assert other.evaluate('document.documentElement.scrollWidth<=innerWidth+1');other.set_viewport_size({'width':390,'height':844})
    assert other.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    other.locator('#metrics-period').select_option('7');other.wait_for_function("document.querySelectorAll('#metrics-rows tr').length===7")
    fail_chart[0]=True;other.reload(wait_until='domcontentloaded');other.wait_for_function("document.querySelector('#metrics-link').getAttribute('href')==='/metrics'");other.locator('#metrics-content').wait_for(state='visible');other.wait_for_function("document.querySelector('#metrics-chart-status').textContent.length>0");assert other.locator('#metrics-rows tr').count()==30
    fail_chart[0]=False
    # Sign-out invalidates the dashboard in other tabs before another report can load.
    page.reload(wait_until='domcontentloaded');page.wait_for_function("document.querySelector('#account-status').textContent.includes('a@example.org')")
    page.locator('#navigation-toggle').click();page.locator('#account-action').click();other.locator('#metrics-content').wait_for(state='hidden');assert not other.locator('#metrics-link').is_visible()
    control('/__fixture/person?id=b');other.goto(site+'/',wait_until='domcontentloaded');other.locator('#navigation-toggle').click();other.locator('#account-action').click();other.wait_for_function("document.querySelector('#account-status').textContent.includes('b@example.org')");assert not other.locator('#metrics-link').is_visible()
    response=other.goto(site+'/metrics',wait_until='domcontentloaded');assert response.status==403;assert not other.locator('#metrics-content').is_visible()
    other.locator('#privacy-settings').click();other.locator('#consent-analytics').uncheck();other.locator('#statistics-allow').click()
    assert other.evaluate("localStorage.getItem('aviquiz:metrics-visitor:v1')") is None
    assert all('cookie' not in s['headers'] and 'authorization' not in s['headers'] for s in sent)
    assert not errors,errors
    summary=control('/__fixture/metrics-summary');assert summary['totals']['completed']>=1
    print(json.dumps({'language':lang,'consentUpgrade':True,'separateChoices':True,'practiceEmission':True,'sharedRecognition':True,'authorizedCharts':True,'signOutClears':True,'noIdentityOrScores':True}),flush=True)
    context.close()
   browser.close()
 finally:
  process.terminate()
  try:process.wait(timeout=15)
  except subprocess.TimeoutExpired:process.kill();process.wait()
