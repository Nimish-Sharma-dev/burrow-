import json, shutil, os
meta = json.load(open('out/meta.json'))
P = '/home/claude/burrow/public/pets/hamster'
shutil.rmtree(P, ignore_errors=True); os.makedirs(P + '/img')
def state(pose, anim_by_fx=None, keep=None, motion=None, loop=True):
    m = meta[pose]
    shutil.copy(f'out/poses/{pose}.png', f'{P}/img/{pose}.png')
    fx = []
    for i, f in enumerate(m['fx']):
        if keep is not None and f['file'] not in keep: continue
        shutil.copy(f"out/fx/{f['file']}", f"{P}/img/{f['file']}")
        anim = (anim_by_fx or {}).get(f['file'], 'pop')
        fx.append(dict(image=f"img/{f['file']}", x=f['x'], y=f['y'], w=f['w'], h=f['h'], anim=anim, delay=round(i * 0.35, 2)))
    d = dict(image=f'img/{pose}.png', size=[m['w'], m['h']], feet=m['feet'], effects=fx)
    if motion: d['motion'] = motion
    return d
st = {}
st['idle'] = state('p01', keep=[])
st['wave'] = state('p02', motion='cheer')
st['sleep'] = state('p03', anim_by_fx={f['file']: 'zzz' for f in meta['p03']['fx']}, motion='sleep')
st['confused'] = state('p04', anim_by_fx={'p04_0.png': 'bob', 'p04_1.png': 'bob'}, motion='tilt')
st['listening'] = state('p05', anim_by_fx={f['file']: 'note' for f in meta['p05']['fx']}, motion='sway')
st['nudge'] = state('p06', motion='peek')
st['snack'] = state('p07', anim_by_fx={'p07_0.png': 'rise'}, motion='chew')
st['typing'] = state('p08', keep=[], motion='type')
walk_fx = {'p09_0.png': 'dust', 'p09_3.png': 'streak', 'p09_4.png': 'streak', 'p09_5.png': 'streak'}
st['walk'] = state('p09', anim_by_fx=walk_fx, keep=list(walk_fx), motion='run')
st['celebrate'] = state('p12', anim_by_fx={f['file']: 'twinkle' for f in meta['p12']['fx']}, motion='party')
st['walk']['facing'] = 'right'
ANCHORS = {
 'idle': dict(head=(128,62,125,0), eyes=(134,110,150,-10), neck=(130,178,135,0), side=(252, 232, 110, 0)),
 'wave': dict(head=(160,52,125,0), eyes=(150,86,150,-4), neck=(150,172,140,0), side=(288, 222, 100, 0)),
 'sleep': dict(head=(112,62,105,-18), eyes=(115,132,120,-30), neck=(96,176,80,0)),
 'confused': dict(head=(108,56,115,-10), eyes=(132,112,140,-16), neck=(126,186,130,0), side=(256, 222, 100, 0)),
 'listening': dict(eyes=(146,127,150,0), neck=(150,198,130,0)),
 'nudge': dict(head=(168,56,135,0), eyes=(165,106,170,0)),
 'snack': dict(head=(130,50,115,0), eyes=(132,85,140,0)),
 'typing': dict(head=(150,58,110,0), eyes=(144,127,130,0)),
 'walk': dict(head=(132,56,115,6), eyes=(203,99,100,-3), neck=(190,150,100,12), side=(288, 222, 90, 0)),
 'celebrate': dict(head=(130,56,115,0), eyes=(143,97,140,0)),
}
HIDE = {'sleep':['held'], 'listening':['hat','held'], 'nudge':['neck','held'], 'snack':['neck','held'], 'typing':['neck','held'], 'celebrate':['neck','held']}
for k,a in ANCHORS.items():
    st[k]['anchors'] = {n: dict(x=v[0], y=v[1], w=v[2], rot=v[3]) for n,v in a.items()}
    if k in HIDE: st[k]['hide'] = HIDE[k]
manifest = dict(format=1, id='hamster', name='Hamster', author='Burrow', version='1.0.0',
                note='Reference height (px of the idle image) used to scale all states consistently.',
                referenceHeight=meta['p01']['h'], states=st)
json.dump(manifest, open(P + '/manifest.json', 'w'), indent=2)
print(sorted(os.listdir(P + '/img')))
