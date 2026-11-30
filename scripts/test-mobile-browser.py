#!/usr/bin/env python3
"""DOM-only responsive Chromium checks. Local fixtures; no remote calls or captures.
Uses the existing collector Playwright environment; see MOBILE.md for invocation.
Real iOS/Android verification is still required before production.
"""
import json
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / 'dist/data.json').read_text())
BIRDS = [b for b in DATA['birds'] if b['photos']][:2]
NODES = [
    dict(id='world', name='World', kind='world', supported=True),
    dict(id='continent:South America', name='South America', kind='continent', parent='world', supported=True),
    dict(id='continent:North America', name='North America', kind='continent', parent='world', supported=True),
    dict(id='CO', name='Colombia', kind='country', parent='continent:South America', supported=True, quizSupported=True),
    dict(id='EC', name='Ecuador', kind='country', parent='continent:South America', supported=False),
    dict(id='CO-CAL', name='Caldas', kind='subnational1', parent='CO', supported=True, quizSupported=True),
    dict(id='CO-GUV', name='Guaviare', kind='subnational1', parent='CO', supported=True, quizSupported=True),
    dict(id='LTEST', name='Test hotspot', kind='hotspot', parent='CO-CAL', supported=True, quizSupported=True),
    dict(id='LTESTGUV', name='Guaviare hotspot', kind='hotspot', parent='CO-GUV', supported=True, quizSupported=True),
]
BY_ID = {n['id']: n for n in NODES}

def setup(context, language):
    context.add_init_script("localStorage.setItem('aviquiz:statistics-consent:v1','decline');localStorage.setItem('aviquiz:site-consent:v2',JSON.stringify({version:2,statistics:'decline',analytics:'decline'}))")
    failures = {'photo': False, 'directory': False}
    def respond(route):
        url = urlparse(route.request.url)
        def value(data, status=200):
            route.fulfill(status=status, content_type='application/json', body=json.dumps(data))
        if route.request.resource_type == 'image':
            if failures['photo']:
                route.abort()
            else:
                route.fulfill(content_type='image/svg+xml', body='<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#abc"/></svg>')
            return
        if url.netloc != 'quiz.test':
            route.abort()
            return
        path = url.path
        if path == '/api/geography':
            q = parse_qs(url.query);ident = q['parent'][0];kind = q['type'][0]
            if failures['directory'] and ident == 'CO':
                failures['directory'] = False;value({}, 503);return
            ancestors = [];node = BY_ID[ident]
            while node:
                ancestors.insert(0, node);node = BY_ID.get(node.get('parent'))
            children = [n for n in NODES if n.get('parent') == ident and (n['kind'] == 'hotspot') == (kind == 'hotspots')]
            value(dict(parent=BY_ID[ident], ancestors=ancestors, children=children, notice='', fetchedAt=None))
        elif path == '/api/geography/catalog':
            value(dict(families=[], coverage=dict(species=2, geographies=1, sites=1)))
        elif path == '/api/geography/quiz':
            value(dict(placeName='Colombia', species=BIRDS, pool=BIRDS, sampledSeasons=3, notice=''))
        elif path == '/geography-seed.json':
            value(dict(nodes=NODES))
        elif path == '/api/account':
            value(dict(kind='guest'))
        elif path == '/api/annotations':
            value(dict(annotations=[], coverage={}))
        elif path == '/auth-config.mjs':
            route.fulfill(content_type='text/javascript', body='export const authConfig={enabled:false};')
        else:
            name = {'/':'index.html', '/quiz':'index.html', '/statistics':'index.html', '/play':'play.html', '/explore':'explore.html'}.get(path)
            if name and language != 'en':
                name = name.replace('.html', '.' + language + '.html')
            file = (ROOT / 'dist' / (name or path.lstrip('/'))).resolve()
            if file.is_relative_to(ROOT / 'dist') and file.is_file():
                kind = {'.html':'text/html', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json'}.get(file.suffix, 'text/plain')
                route.fulfill(path=str(file), content_type=kind)
            else:
                route.abort()
    context.route('**/*', respond)
    return failures

def no_overflow(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), page.evaluate('({width:innerWidth,scroll:document.documentElement.scrollWidth})')

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    for language in ['en', 'es-CO']:
        for width in [320, 390, 760]:
            context = browser.new_context(viewport=dict(width=width, height=844), has_touch=True)
            failures = setup(context, language);page = context.new_page();errors=[]
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto('https://quiz.test/', wait_until='networkidle')
            no_overflow(page)
            toggle = page.locator('#navigation-toggle');assert toggle.is_visible()
            assert not page.locator('#main-navigation').is_visible()
            toggle.click();assert page.locator('#nav-statistics').is_visible()
            page.keyboard.press('Escape');assert not page.locator('#main-navigation').is_visible()
            assert page.locator('#interface-language').is_visible()
            page.set_viewport_size(dict(width=1200,height=844));page.locator('#nav-statistics').focus()
            page.set_viewport_size(dict(width=width,height=844))
            page.wait_for_function("document.activeElement.id==='navigation-toggle'")
            assert not page.locator('#main-navigation').is_visible()
            page.goto('https://quiz.test/explore', wait_until='networkidle')
            page.locator('[data-location-id="continent:South America"]').click()
            assert page.locator('.location-column:visible').count() == 1
            assert page.locator('[data-location-id="EC"]').is_disabled()
            failures['directory'] = True;page.locator('[data-location-id="CO"]').click()
            message = json.loads((ROOT / 'locales' / language / 'geography-ui.json').read_text())['locations_could_not_load_select_this_place_again_to_ret_54e85ab7']
            page.wait_for_function("m=>document.querySelector('#geo-loading').textContent===m", arg=message)
            page.locator('[data-location-id="CO"]').click()
            page.locator('[data-location-id="CO-CAL"]').wait_for(state='visible')
            page.locator('#geo-count').fill('2');dates=page.locator('#geo-start').input_value()
            page.locator('.location-column:visible .location-back').click()
            assert page.locator('[data-location-id="CO"]').is_visible()
            assert page.locator('#geo-count').input_value() == '2'
            assert page.locator('#geo-start').input_value() == dates
            page.locator('[data-location-id="CO"]').click()
            page.locator('[data-location-id="CO-CAL"]').wait_for(state='visible')
            page.set_viewport_size(dict(width=1200,height=844));assert page.locator('#geo-list-0').is_visible()
            page.set_viewport_size(dict(width=width,height=844));assert page.locator('.location-column:visible').count()==1
            page.locator('[data-location-id="CO-GUV"]').click()
            page.locator('[data-location-id="LTESTGUV"]').wait_for(state='visible')
            assert page.locator('.location-column:visible').count()==1
            no_overflow(page)
            page.locator('.family-help-button[popovertarget="geo-help-season"]').click();assert page.locator('#geo-help-season').is_visible()
            page.locator('#geo-help-season button').click()
            page.goto('https://quiz.test/play?geo=CO&from=2000-11-01&to=2000-11-30&questions=2',wait_until='networkidle')
            page.locator('#question-image').wait_for(state='visible')
            assert page.evaluate('document.activeElement.id') != 'answer'
            assert page.locator('#photo-credit').inner_text()
            no_overflow(page)
            page.locator('#zoom-photo').click();assert page.locator('#photo-zoom').is_visible()
            assert page.locator('#photo-zoom-credit').inner_text()
            page.locator('#photo-zoom button').click()
            page.locator('#answer').fill('test wrong answer');page.locator('#check').click()
            assert page.locator('#next').is_visible()
            page.locator('#next').click();page.locator('#question-image').wait_for(state='visible')
            assert page.evaluate('document.activeElement.id') != 'answer'
            page.set_viewport_size(dict(width=844,height=width));assert page.locator('#question-number').inner_text().endswith('2 / 2')
            no_overflow(page)
            page.locator('#reveal').click();page.locator('#next').click()
            assert page.locator('#results').is_visible();no_overflow(page)
            # Exhausted image candidates remain unscored and can be skipped.
            failures['photo'] = True
            page.goto('https://quiz.test/play?geo=CO&from=2000-11-01&to=2000-11-30&questions=1',wait_until='networkidle')
            page.locator('#unavailable').wait_for(state='visible');page.locator('#unavailable').click()
            assert page.locator('#results').is_visible()
            page.goto('https://quiz.test/statistics',wait_until='networkidle');no_overflow(page)
            page.evaluate("localStorage.removeItem('aviquiz:statistics-consent:v1')")
            # The initialization fixture normally supplies consent; remove it on
            # this already loaded page and exercise the existing details dialog.
            page.evaluate("document.querySelector('#statistics-consent').showModal()")
            page.locator('#statistics-storage-details').click()
            assert page.locator('#statistics-details').is_visible()
            assert page.locator('#statistics-details').evaluate('(d)=>d.scrollWidth<=d.clientWidth+1')
            page.locator('#statistics-details button').click();page.locator('#statistics-decline').click()
            assert not page.locator('#statistics-consent').is_visible()
            assert not errors, errors
            print(json.dumps(dict(language=language,width=width,passed=True)),flush=True)
            context.close()
    browser.close()
