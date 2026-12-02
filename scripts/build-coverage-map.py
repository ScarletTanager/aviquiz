#!/usr/bin/env python3
"""Generate bundled SVG outlines from Natural Earth (no runtime map service)."""
import argparse,json,math,re
from pathlib import Path

def simplify(points,tolerance=.13):
    if len(points)<4:return points
    a,b=points[0],points[-1];dx,dy=b[0]-a[0],b[1]-a[1];den=dx*dx+dy*dy
    def distance(p):
        t=max(0,min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/den)) if den else 0
        return math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy)
    index=max(range(1,len(points)-1),key=lambda i:distance(points[i]))
    if distance(points[index])<=tolerance:return [a,b]
    return simplify(points[:index+1],tolerance)[:-1]+simplify(points[index:],tolerance)

def shape(rings,preserve_small=False):
    parts=[]
    for ring in rings:
        points=simplify(ring)
        if len(points)<4 and preserve_small:points=ring
        if len(points)<4:continue
        parts.append('M'+'L'.join(f'{(x+180)*3:.1f},{(85-max(-60,min(85,y)))*3:.1f}' for x,y,*_ in points)+'Z')
    return ''.join(parts)

def build(countries,states,status=None):
    status=status or json.loads((Path(__file__).resolve().parent.parent/'data/coverage-map.json').read_text())
    paths=[]
    for feature in countries['features']:
        p=feature['properties'];g=feature['geometry']
        if p['CONTINENT']=='Antarctica':continue
        code=next((p[k] for k in ['ISO_A2','ISO_A2_EH','WB_A2'] if p.get(k) and p[k]!='-99'),'')
        polygons=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
        for polygon in polygons:
            ring=polygon[0];x=sum(v[0] for v in ring)/len(ring);y=sum(v[1] for v in ring)/len(ring)
            americas=p['CONTINENT'] in ['North America','South America'] or (-170<x<-25 and -60<y<85)
            tier='available' if code in status['available']['countries'] else 'soon' if code in status['soon']['countries'] else 'beta' if americas else 'global'
            d=shape(polygon)
            if d:paths.append(f'<path data-coverage-region="{code}" class="coverage-{tier}" d="{d}"/>')
    indexed={f['properties']['postal']:f for f in states['features']}
    for tier in ['soon','available']:
        for code in status[tier]['states']:
            feature=indexed[code.removeprefix('US-')]
            g=feature['geometry'];polygons=g['coordinates'] if g['type']=='MultiPolygon' else [g['coordinates']]
            paths.append('<path data-coverage-region="'+code+'" class="coverage-'+tier+' coverage-state" d="'+''.join(shape(p,True) for p in polygons)+'"/>')
    return '\n'.join(paths)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--countries',type=Path,required=True);p.add_argument('--states',type=Path,required=True);p.add_argument('--output',type=Path,required=True);a=p.parse_args()
    template=a.output.read_text()
    geometry=build(json.loads(a.countries.read_text()),json.loads(a.states.read_text()))
    # Preserve the established country resolution; only refresh status and state overlays.
    existing=re.findall(r'<path data-coverage-region="(?!US-)[^"]+"[^>]+/>',template)
    if existing:
        status=json.loads((Path(__file__).resolve().parent.parent/'data/coverage-map.json').read_text())
        def recolor(path):
            code=re.search(r'data-coverage-region="([^"]+)"',path).group(1)
            tier=next((tier for tier in ['available','soon'] if code in status[tier]['countries']),None)
            return re.sub(r'class="coverage-[a-z]+"','class="coverage-'+tier+'"',path) if tier else path
        overlays=re.findall(r'<path data-coverage-region="US-[^"]+"[^>]+/>',geometry)
        geometry='\n'.join([*(recolor(path) for path in existing),*overlays])
    updated,count=re.subn(r'<!--coverage-paths-start-->.*?<!--coverage-paths-end-->',lambda _: '<!--coverage-paths-start-->\n'+geometry+'\n<!--coverage-paths-end-->',template,flags=re.S)
    if count!=1:raise ValueError('Output must be the map partial with exactly one geometry marker pair')
    a.output.write_text(updated)
