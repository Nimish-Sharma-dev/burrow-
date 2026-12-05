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
manifest = dict(format=1, id='hamster', name='Hamster', author='Burrow', version='1.0.0',
                note='Reference height (px of the idle image) used to scale all states consistently.',
                referenceHeight=meta['p01']['h'], states=st)
json.dump(manifest, open(P + '/manifest.json', 'w'), indent=2)
print(sorted(os.listdir(P + '/img')))
