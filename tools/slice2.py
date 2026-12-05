import numpy as np, json, os, shutil
from PIL import Image
from scipy import ndimage as ndi

im = Image.open('/mnt/user-data/uploads/1796145755033_image.png').convert('RGB')
a = np.asarray(im).astype(np.float32)
H, W, _ = a.shape
r, g, b = a[..., 0], a[..., 1], a[..., 2]
dist = np.sqrt(((255 - a) ** 2).sum(axis=2))

fg = dist > 14
lab, _ = ndi.label(~fg)
border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
solid = ~np.isin(lab, list(border))

# drop the soft lavender floor shadow (light + bluish)
shadow = (b - r > 9) & (r > 160) & (b > 195)
shadow = ndi.binary_dilation(shadow, iterations=1) & (dist < 120)
solid &= ~shadow
solid = ndi.binary_opening(solid, structure=np.ones((2, 2)))

lab2, n2 = ndi.label(solid, structure=np.ones((3, 3)))
objs = ndi.find_objects(lab2)
comps = []
for i, sl in enumerate(objs, start=1):
    m = lab2[sl] == i
    area = int(m.sum())
    if area < 40: continue
    comps.append(dict(id=i, area=area, sl=sl))

COLW, ROWH = W / 4, H / 3
def cell(sl):
    cy = (sl[0].start + sl[0].stop) / 2; cx = (sl[1].start + sl[1].stop) / 2
    return int(cy // ROWH) * 4 + int(cx // COLW)

bodies = sorted([c for c in comps if c['area'] > 2500], key=lambda c: (int(((c['sl'][0].start + c['sl'][0].stop) / 2) // ROWH), (c['sl'][1].start + c['sl'][1].stop) / 2))
assert len(bodies) == 12, len(bodies)
def bdist(a_, b_):
    dy = max(a_[0].start - b_[0].stop, b_[0].start - a_[0].stop, 0)
    dx = max(a_[1].start - b_[1].stop, b_[1].start - a_[1].stop, 0)
    return (dx * dx + dy * dy) ** .5
by_cell = {i: [bodies[i]] for i in range(12)}
for c in comps:
    if c in bodies: continue
    k = min(range(12), key=lambda i: bdist(c['sl'], bodies[i]['sl']))
    by_cell[k].append(c)

def make_rgba(mask, box):
    x0, y0, x1, y1 = box
    m = mask[y0:y1, x0:x1]
    m = ndi.binary_erosion(np.pad(m, 4), iterations=1)
    al = ndi.gaussian_filter(m.astype(np.float32), 0.8)
    al = np.clip((al - 0.15) / 0.7, 0, 1)
    rgb = np.pad(a[y0:y1, x0:x1], ((4, 4), (4, 4), (0, 0)), mode='edge')
    out = np.dstack([rgb, al * 255]).astype(np.uint8)
    return Image.fromarray(out, 'RGBA')

os.makedirs('out/poses', exist_ok=True); os.makedirs('out/fx', exist_ok=True)
meta = {}
for ci in range(12):
    cs = by_cell.get(ci, [])
    big = [c for c in cs if c['area'] > 2500]
    mainmask = np.zeros((H, W), bool)
    for c in big: mainmask |= lab2 == c['id']
    near = ndi.binary_dilation(mainmask, iterations=8)
    fx = []
    for c in cs:
        if c in big: continue
        m = lab2 == c['id']
        if (m & near).any(): mainmask |= m
        else: fx.append(c)
    ys, xs = np.where(mainmask)
    box = (xs.min() - 0, ys.min() - 0, xs.max() + 1, ys.max() + 1)
    pad = 4
    # crop box in padded coords = box expanded by pad (make_rgba pads by 4 w/ edge)
    img = make_rgba(mainmask, (max(box[0] - 4, 0), max(box[1] - 4, 0), min(box[2] + 4, W), min(box[3] + 4, H)))
    origin = (max(box[0] - 4, 0) - 4, max(box[1] - 4, 0) - 4)  # image px -> sheet px offset
    # make_rgba pads 4 on all sides, so the sheet origin of the output is (x0-4, y0-4)
    name = f'p{ci+1:02d}'
    img.save(f'out/poses/{name}.png')
    fl = []
    for k, c in enumerate(sorted(fx, key=lambda c: -c['area'])):
        sl = c['sl']; fb = (sl[1].start - 2, sl[0].start - 2, sl[1].stop + 2, sl[0].stop + 2)
        fimg = make_rgba(lab2 == c['id'], fb)
        fn = f'{name}_{k}.png'; fimg.save(f'out/fx/{fn}')
        fl.append(dict(file=fn, x=int(fb[0] - 4 - origin[0]), y=int(fb[1] - 4 - origin[1]), w=int(fimg.width), h=int(fimg.height),
                       col=[int(v) for v in a[sl][(lab2[sl] == c['id'])].mean(axis=0)], area=int(c['area'])))
    meta[name] = dict(w=int(img.width), h=int(img.height), fx=fl,
                      # feet: bottom of body, horizontally centred
                      feet=[int(img.width // 2), int(img.height - 5)])
    print(name, img.size, len(fl), [(f['file'], f['col'], f['area']) for f in fl])
json.dump(meta, open('out/meta.json', 'w'), indent=1)

# contact sheet on dark + light backgrounds
sheet = Image.new('RGBA', (1600, 1100), (52, 46, 42, 255))
x = y = 10; rowh = 0
for ci in range(12):
    n = f'p{ci+1:02d}'; p = Image.open(f'out/poses/{n}.png')
    if x + p.width + 200 > 1600: x = 10; y += rowh + 20; rowh = 0
    bgc = Image.new('RGBA', p.size, (52, 46, 42, 255)); sheet.alpha_composite(p, (x, y))
    for f in meta[n]['fx']:
        fi = Image.open(f"out/fx/{f['file']}"); sheet.alpha_composite(fi, (x + f['x'], y + f['y']))
    x += p.width + 40; rowh = max(rowh, p.height)
sheet.convert('RGB').save('contact_dark.png')
