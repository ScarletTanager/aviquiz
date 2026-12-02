#!/usr/bin/env python3
"""Real multi-tab cookies/DOM with a loopback fake provider. No captures/live AWS calls."""
import json, os, subprocess, tempfile, time, urllib.parse, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parent.parent
node=os.environ.get('AVIQUIZ_NODE','node')
with tempfile.TemporaryFile(mode='w+') as log:
    process=subprocess.Popen([node,str(ROOT/'scripts/session-browser-fixture.mjs'),'--trips'],cwd=ROOT,stdout=log,stderr=log,text=True)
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
                context=browser.new_context(ignore_https_errors=True,is_mobile=language=='en',has_touch=language=='en',viewport={'width':390 if language=='en' else 1280,'height':844})
                context.add_cookies([dict(name='aviquiz-language',value=language,url=site)])
                context.add_init_script("if(location.origin==="+json.dumps(site)+"){localStorage.setItem('aviquiz:site-consent:v2',JSON.stringify({version:2,statistics:'decline',analytics:'decline'}))}")
                fail_write=[False]
                def route(r):
                    url=urllib.parse.urlparse(r.request.url)
                    if url.netloc=='login.fixture.test':
                        if url.path=='/logout':r.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(site+'/')+')</script>');return
                        callback=control('/__fixture/authorize?'+url.query)['callback']
                        r.fulfill(content_type='text/html',body='<script>location.replace('+json.dumps(callback)+')</script>');return
                    if fail_write[0] and url.path.startswith('/api/trips/') and r.request.method=='PUT':r.fulfill(status=503,content_type='application/json',body=json.dumps({'error':'Temporary trip storage test failure'}));return
                    if r.request.resource_type=='image':r.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"/>');return
                    if url.netloc!=host:r.abort();return
                    r.continue_()
                context.route('**/*',route)
                page=context.new_page();page.set_default_timeout(15000)
                errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                dialogs=[]
                def accept(dialog):dialogs.append(dialog.message);dialog.accept()
                page.on('dialog',accept)
                page.goto(site+'/trips',wait_until='domcontentloaded')
                page.locator('#trip-library').wait_for(state='visible')
                assert page.locator('#trip-delete').is_hidden()
                def choose_stop(index,path,date='2026-09-20'):
                    md=date[-5:];page.locator('.trip-date-month').nth(index).select_option(str(int(md[:2])));page.locator('.trip-date-day').nth(index).select_option(str(int(md[3:])))
                    page.locator('.trip-choose-location').nth(index).click()
                    picker=page.frame_locator('#trip-location-frame')
                    for depth,place in enumerate(path):
                        if page.viewport_size['width']<=760:
                            picker.locator('.location-choice[data-location-id="'+place+'"]').click()
                        else:picker.locator('#geo-list-'+str(depth)).select_option(place)
                    assert picker.locator('body').evaluate('(e)=>e.scrollWidth<=innerWidth'), 'Picker must not overflow its viewport'
                    if page.viewport_size['width']<=760:assert picker.locator('.location-choice:visible').first.bounding_box()['height']>=44
                    picker.locator('#geo-use-location:enabled').click()
                    page.locator('#trip-location-dialog').wait_for(state='hidden')
                page.locator('#route-title').fill('Guest trip')
                page.locator('#route-add-stop').click()
                choose_stop(0,['continent:North America','US','US-NC','US-NC-037','L651593'])
                page.locator('.trip-date-month').first.select_option('1');page.locator('.trip-date-day').first.select_option('31');page.locator('.trip-date-month').first.select_option('2')
                assert page.locator('.trip-date-day').first.input_value()=='29'
                page.locator('.trip-date-month').first.select_option('12');page.locator('.trip-date-day').first.select_option('31');page.locator('#route-add-stop').click()
                assert page.locator('.trip-date-month').nth(1).input_value()=='1';assert page.locator('.trip-date-day').nth(1).input_value()=='1'
                page.locator('.route-stop').nth(1).locator('.route-actions button').last.click()
                page.locator('.trip-date-month').first.select_option('9');page.locator('.trip-date-day').first.select_option('20')
                page.locator('#trip-save:enabled').wait_for();page.locator('#trip-save').click()
                page.wait_for_function("localStorage.getItem('aviquiz.saved-trip.v1')!==null")
                assert page.evaluate("JSON.parse(localStorage.getItem('aviquiz.saved-trip.v1')).v")==2
                assert page.evaluate("JSON.parse(localStorage.getItem('aviquiz.saved-trip.v1')).stops[0].date")=='2000-09-20'
                assert dialogs and ('browser' in dialogs[-1] if language=='en' else 'navegador' in dialogs[-1])
                page.remove_listener('dialog',accept);page.once('dialog',lambda d:d.dismiss());page.locator('#route-title').fill('Not saved');page.locator('#trip-save').click()
                assert page.evaluate("JSON.parse(localStorage.getItem('aviquiz.saved-trip.v1')).title")=='Guest trip'
                page.on('dialog',accept)
                page.locator('#route-title').fill('Guest replacement');page.locator('#trip-save').click()
                page.wait_for_function("JSON.parse(localStorage.getItem('aviquiz.saved-trip.v1')).title==='Guest replacement'")
                page.reload(wait_until='domcontentloaded');page.locator('#trip-library').wait_for(state='visible')
                assert page.locator('#route-title').input_value()=='Guest replacement'
                assert page.locator('#route-share').is_disabled()
                control('/__fixture/person?id=a')
                if page.locator('#navigation-toggle').is_visible():page.locator('#navigation-toggle').click()
                page.locator('#account-action').click()
                page.wait_for_function("document.querySelector('#account-status').textContent.includes('a@example.org')")
                page.goto(site+'/trips',wait_until='domcontentloaded');page.locator('#trip-library').wait_for(state='visible')
                page.locator('#trip-new').click();page.locator('#route-title').fill('Account trip '+language)
                page.locator('#route-add-stop').click();choose_stop(0,['continent:North America','US','US-NC','US-NC-037','L651593'])
                page.locator('#route-add-stop').click();assert page.locator('.trip-date-month').nth(1).input_value()=='9';assert page.locator('.trip-date-day').nth(1).input_value()=='21';assert page.locator('#route-stops input[type=date]').count()==0
                choose_stop(1,['continent:South America','CO'])
                page.locator('#trip-save:enabled').wait_for();page.locator('#trip-save').click()
                page.locator('#trip-library-list button',has_text='Account trip '+language).wait_for()
                assert page.locator('#trip-quiz-scope option').count()==3
                fail_write[0]=True;page.locator('#trip-save').click();page.wait_for_function("document.querySelector('#route-error').textContent.includes('Temporary trip storage')")
                assert page.locator('#route-title').input_value()=='Account trip '+language
                fail_write[0]=False
                page.locator('#route-share').click();page.locator('#route-link:not([hidden])').wait_for()
                public=page.locator('#route-link-value').input_value();assert '#saved=' in public
                stranger=browser.new_context(ignore_https_errors=True)
                stranger.add_cookies([dict(name='aviquiz-language',value=language,url=site)])
                stranger.add_init_script("localStorage.setItem('aviquiz:site-consent:v2',JSON.stringify({version:2,statistics:'decline',analytics:'decline'}))")
                stranger.route('**/*',route)
                public_page=stranger.new_page();public_page.set_default_timeout(15000);public_page.on('pageerror',lambda e:errors.append(str(e)))
                public_page.goto(public,wait_until='domcontentloaded');public_page.locator('#route-shared:not([hidden])').wait_for()
                assert public_page.locator('#route-shared-title').inner_text()=='Account trip '+language
                assert public_page.locator('#route-editor').is_hidden()
                assert '2026' not in public_page.locator('#route-shared-stops').inner_text()
                public_page.locator('#trip-quiz-scope').select_option('1')
                public_page.locator('#route-questions').fill('1');public_page.locator('#route-start:enabled').click();public_page.locator('#session').wait_for(state='visible')
                assert not public_page.locator('#session').is_hidden()
                public_page.goto(public,wait_until='domcontentloaded');public_page.locator('#route-shared:not([hidden])').wait_for()
                public_page.locator('#route-questions').fill('1');public_page.locator('#route-start:enabled').click();public_page.locator('#session').wait_for(state='visible')
                public_page.goto(public,wait_until='domcontentloaded');public_page.locator('#route-shared:not([hidden])').wait_for()
                public_page.locator('#route-copy-edit').click();assert public_page.locator('#route-title').input_value()=='Account trip '+language
                public_page.locator('#route-title').fill('Independent copy');assert public_page.locator('#route-share').is_disabled()
                # Private visibility revokes the public link; deletion removes it entirely.
                page.locator('#trip-private').click();page.locator('#trip-private').wait_for(state='hidden')
                public_page.goto(public,wait_until='domcontentloaded');public_page.wait_for_function("document.querySelector('#route-error').textContent.length>0")
                assert public_page.locator('#route-start').is_disabled()
                page.locator('#trip-library-list input[type=checkbox]').first.check();page.locator('#trip-delete').click()
                page.locator('#trip-library-list button',has_text='Account trip '+language).wait_for(state='detached')
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), 'Mobile page must not overflow horizontally'
                assert not errors,errors
                stranger.close();context.close()
            browser.close()
        print('Passed English/Spanish trips DOM flows: guest save/overwrite/reload, account save/public links, stop and full-trip quizzes, privacy revocation, deletion and mobile and desktop widths, shared non-pilot hotspot selection. No screenshots or live identity calls.')
    finally:
        process.terminate()
        try:process.wait(timeout=10)
        except subprocess.TimeoutExpired:process.kill();process.wait()
