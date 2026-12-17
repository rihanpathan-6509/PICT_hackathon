"""Build browser geography from the exact project ADM2 Git LFS object."""
import hashlib, json, sys
from pathlib import Path
from itertools import combinations
from shapely import geometry, coverage_simplify, coverage_is_valid, set_precision
blob = Path(sys.argv[1]).read_bytes()
assert hashlib.sha256(blob).hexdigest() == 'f7d1fdc9f969f3d46866f9f10a5ea1a0f7c4e02bdc0e8cc32e390bbb7bf5d657'
source = json.loads(blob)['features']
names = "Washim|Ahmadnagar|Latur|Solapur|Nashik|Osmanabad|Sindhudurg|Kolhapur|Chandrapur|Akola|Parbhani|Yavatmal|Nanded|Dhule|Satara|Sangli|Hingoli|Pune|Gondiya|Amravati|Nandurbar|Ratnagiri|Wardha|Aurangabad|Buldana|Gadchiroli|Jalgaon|Raigarh|Bhandara|Bid|Jalna|Thane|Palghar|Mumbai|Mumbai Suburban|Nagpur".split('|')
aliases = dict(Ahmadnagar="Ahilyanagar",Osmanabad="Dharashiv",Aurangabad="Chhatrapati Sambhajinagar",Raigarh="Raigad",Bid="Beed",Gondiya="Gondia",Buldana="Buldhana")
area=geometry.box(72.5,15.5,81,22.1)
selection={}
for row in source:
    name=row['properties']['shapeName']
    if name not in names: continue
    shape=geometry.shape(row['geometry'])
    if not area.contains(shape.centroid): continue
    assert name not in selection and shape.is_valid and shape.area>0
    selection[name]=(row['properties']['shapeID'],shape)
assert len(selection)==len(names)==36
ids, shapes=zip(*(selection[n] for n in names))
assert len(set(ids))==36
edges=[[] for n in names]
for i,j in combinations(range(36),2):
    a,b=shapes[i],shapes[j]
    assert a.intersection(b).area<1e-8
    if a.boundary.intersection(b.boundary).length>0:
        edges[i].append(aliases.get(names[j],names[j]))
        edges[j].append(aliases.get(names[i],names[i]))
assert coverage_is_valid(shapes)
simple=coverage_simplify(shapes,.007)
features=[]
for i,s in enumerate(simple):
    s=set_precision(s,.0001)
    assert s.is_valid and not s.is_empty
    pt=s.representative_point()
    features.append(dict(type='Feature',properties=dict(name=aliases.get(names[i],names[i]),source=names[i],
        id=ids[i],adjacent=edges[i],xy=[pt.x,pt.y]),geometry=geometry.mapping(s)))
out=Path('public/geography/maharashtra.json')
out.parent.mkdir(exist_ok=True,parents=True)
out.write_text(json.dumps(dict(type="FeatureCollection",features=features),separators=(',',':')))
print(len(features),sum(map(len,edges))//2,out.stat().st_size)
print([(names[i],edges[i]) for i in [1,17,29,4]])
