import sys, numpy as np, subprocess, os
import os
MONO=os.path.join(os.path.dirname(os.path.abspath(__file__)),'mono.png')
from PIL import Image, ImageDraw, ImageFilter
src,dst=sys.argv[1],sys.argv[2]
im=Image.open(src).convert('RGB'); W,H=im.size
a=np.asarray(im).astype(int)
# search region: top-left area
rx,ry=int(W*0.45),int(H*0.25)
reg=a[:ry,:rx]
bright=(reg.min(axis=2)>200)
# column/row projection of the badge: find the bright blob that is wide (square), not thin text
from scipy import ndimage
lab,n=ndimage.label(bright)
best=None
for i,sl in enumerate(ndimage.find_objects(lab),1):
    h=sl[0].stop-sl[0].start; w=sl[1].stop-sl[1].start
    fill=(lab[sl]==i).mean()
    if h>W*0.02 and w>W*0.02 and 0.75<w/h<1.33 and fill>0.6:
        if best is None or w*h>best[2]*best[3]: best=(sl[1].start,sl[0].start,w,h)
if not best: print('NOBADGE'); sys.exit(2)
x,y,w,h=best; s=max(w,h)
print('badge',x,y,w,h)
pad=int(s*0.06)
size=s+2*pad
m=Image.open(MONO).convert('RGBA').resize((size,size),Image.LANCZOS)
# thin cream ring so it reads on dark backgrounds
ring=Image.new('RGBA',(size+8,size+8),(0,0,0,0)); d=ImageDraw.Draw(ring)
r=int((size+8)*0.29)
d.rounded_rectangle((0,0,size+7,size+7),radius=r,fill=(245,242,235,90))
# erase old badge: fill with local background color sampled around
bg=np.median(np.concatenate([a[max(0,y-pad*3):y-pad, x:x+w].reshape(-1,3), a[y:y+h, max(0,x-pad*3):x-pad].reshape(-1,3)]),axis=0)
out=im.copy(); dd=ImageDraw.Draw(out)
dd.rounded_rectangle((x-pad,y-pad,x+w+pad,y+h+pad),radius=int(s*0.3),fill=tuple(int(c) for c in bg))
cx,cy=x+w//2,y+h//2
out.paste(ring,(cx-(size+8)//2,cy-(size+8)//2),ring)
out.paste(m,(cx-size//2,cy-size//2),m)
if dst.lower().endswith(('.jpg','.jpeg')): out.save(dst,quality=93)
else: out.save(dst)
