#!/usr/bin/env python3
"""Real multi-tab cookies/DOM with a loopback fake provider. No captures/live AWS calls."""
import json, os, subprocess, tempfile, time, urllib.parse, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parent.parent
node=os.environ.get('AVIQUIZ_NODE','node')
with tempfile.TemporaryFile(mode='w+') as log:
    process=subprocess.Popen([node,str(ROOT/'scripts/session-browser-fixture.mjs')],cwd=ROOT,stdout=log,stderr=log,text=True)
    try:
        deadline=time.monotonic()+20
        while True:
            log.seek(0);first=log.readline()
            if first.startswith('{') and json.loads(first).get('fixtureReady'):break
            assert process.poll() is None,'Fixture exited before becoming ready'
            assert time.monotonic()<deadline,'Fixture startup timed out'
            time.sleep(.05)
        origin='http://127.0.0.1:'+str(json.loads(first)['port']);site=json.loads(first)['origin'];host=urllib.parse.urlparse(site).netloc
        def control(path):
            with urllib.request.urlopen(origin+path) as response:return json.load(response)
        with sync_playwright() as p:
            browser=p.chromium.launch(headless=True)
            for language in ['en','es-CO']:
                for fallback in [False,True]:
                    context=browser.new_context(ignore_https_errors=True)
                    context.add_cookies([dict(name='aviquiz-language',value=language,url=site)])
                    context.add_init_script("if(location.origin==="+json.dumps(site)+"){localStorage.setItem('aviquiz:statistics-consent:v1','decline');localStorage.setItem('aviquiz:site-consent:v2',JSON.stringify({version:2,statistics:'decline',analytics:'decline'}))}")
                    if fallback:context.add_init_script('window.BroadcastChannel=undefined')
                    requests=[]
                    def route(request):
                        url=urllib.parse.urlparse(request.request.url);requests.append(dict(host=url.netloc,path=url.path))
                        if url.netloc=='login.fixture.test':
                            if url.path=='/logout':request.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(site+'/')+')</script>');return
                            assert url.path=='/oauth2/authorize'
                            callback=control('/__fixture/authorize?'+url.query)['callback']
                            request.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(callback)+')</script>');return
                        if request.request.resource_type=='image':request.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#abc"/></svg>');return
                        if url.netloc!=host:request.abort();return
                        request.continue_()
                    context.route('**/*',route)
                    errors=[];context.on('page',lambda page:page.on('pageerror',lambda e:errors.append(str(e))))
                    a=context.new_page();a.set_default_timeout(20000)
                    a.goto(site+'/quiz',wait_until='domcontentloaded')
                    a.locator('#account-action:not([hidden])').wait_for()
                    assert not a.locator('#account-status').inner_text().startswith('Signed in')
                    a.locator('#count').fill('2');a.locator('#start').click();a.locator('#session').wait_for(state='visible')
                    question=a.locator('#question-number').inner_text()
                    b=context.new_page();b.set_default_timeout(20000);b.goto(site+'/',wait_until='domcontentloaded')
                    control('/__fixture/person?id=a');b.locator('#account-action').click()
                    try:
                        b.wait_for_function("document.querySelector('#account-status')?.textContent.includes('a@example.org')")
                    except Exception:
                        log.seek(0);events=[]
                        for line in log:
                            try:
                                item=json.loads(line);events.append({k:item[k] for k in ['event','code','operation','status'] if k in item})
                            except ValueError:pass
                        print(json.dumps(dict(host=urllib.parse.urlparse(b.url).netloc,path=urllib.parse.urlparse(b.url).path,requests=requests[-16:],status=b.locator('#account-status').all_text_contents(),cookies=[dict(name=c['name'],domain=c['domain'],secure=c['secure']) for c in context.cookies()],events=events[-12:])),flush=True)
                        raise
                    a.wait_for_function("document.querySelector('#account-status')?.textContent.includes('a@example.org')")
                    assert a.locator('#question-number').inner_text()==question and a.locator('#session').is_visible()
                    c=context.new_page();c.goto(site+'/statistics',wait_until='domcontentloaded');c.wait_for_function("document.querySelector('#account-status')?.textContent.includes('a@example.org')")
                    a.reload(wait_until='domcontentloaded');a.wait_for_function("document.querySelector('#account-status')?.textContent.includes('a@example.org')")
                    a.locator('#count').fill('2');a.locator('#start').click();a.locator('#session').wait_for(state='visible')
                    assert c.evaluate("async()=>(await (await fetch('/api/statistics')).json()).histories.photo.quizzes")==1
                    cookies=context.cookies(site);session=next(x for x in cookies if x['name']=='__Host-aviquiz-session')
                    assert session['secure'] and session['httpOnly'] and session['expires']>time.time()+3600
                    assert '__Host-aviquiz-session' not in b.evaluate('document.cookie')
                    assert not b.evaluate("Object.keys(localStorage).some(k=>k.startsWith('oidc.')) || Object.keys(sessionStorage).some(k=>k.startsWith('oidc.user:'))")
                    assert 'aviquiz:account-signal:v1' not in b.evaluate('Object.keys(localStorage)')
                    # A new explicit sign-in replaces A with B in every open tab.
                    control('/__fixture/person?id=b')
                    b.evaluate("async()=>{const r=await fetch('/api/session/start',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});location.assign((await r.json()).url)}")
                    for page in [a,b,c]:page.wait_for_function("document.querySelector('#account-status')?.textContent.includes('b@example.org')")
                    a.wait_for_function("document.querySelector('#invite-link').hidden")
                    assert a.locator('#session').is_visible()
                    a.locator('#nav-statistics').click()
                    assert a.evaluate("async()=>(await (await fetch('/api/statistics')).json()).histories.photo.quizzes")==0
                    assert a.locator('#statistics-latest-summary').inner_text()==c.locator('#statistics-latest-summary').inner_text()
                    protected=a.evaluate("async()=>({invites:(await fetch('/api/invitations')).status,stale:(await fetch('/api/account',{headers:{'x-aviquiz-account':'fixture-person-a'}})).status})")
                    assert protected==dict(invites=403,stale=409),protected
                    state=context.storage_state()
                    restored=browser.new_context(storage_state=state,ignore_https_errors=True);restored.route('**/*',route)
                    restored_page=restored.new_page();restored_page.goto(site+'/',wait_until='domcontentloaded');restored_page.wait_for_function("document.querySelector('#account-status')?.textContent.includes('b@example.org')")
                    restored.close()
                    b.locator('#account-action').click()
                    for page in [a,c]:page.wait_for_function("!document.querySelector('#account-status')?.textContent.includes('@example.org')")
                    assert a.evaluate("async()=>(await fetch('/api/statistics')).status")==401
                    assert not errors,errors
                    context.close()
                    # A real browser-context restart restores only persistent
                    # cookies/storage; no sessionStorage/token copying is used.
                    # This saved session was revoked above, so restoration must deny it.
                    restarted=browser.new_context(storage_state=state,ignore_https_errors=True);restarted.route('**/*',route)
                    page=restarted.new_page();page.goto(site+'/',wait_until='domcontentloaded');page.wait_for_function("document.querySelector('#account-action')&&!document.querySelector('#account-action').hidden")
                    assert 'b@example.org' not in page.locator('#account-status').inner_text()
                    restarted.close()
                    print(json.dumps(dict(language=language,storageFallback=fallback,sharedCookie=True,liveTabUpdates=True,accountSwitch=True,statisticsIsolated=True,guestQuizUninterrupted=True,revokedRestartDenied=True)),flush=True)
            browser.close()
    finally:
        process.terminate()
        try:process.wait(timeout=10)
        except subprocess.TimeoutExpired:process.kill();process.wait()
