import sys,subprocess,numpy as np,json
import os
MONO=os.path.join(os.path.dirname(os.path.abspath(__file__)),'mono.png')
from PIL import Image,ImageDraw
from scipy import ndimage
src,dst=sys.argv[1],sys.argv[2]
dur=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',src]))
def frame(t):
    subprocess.run(['ffmpeg','-v','error','-y','-ss',str(t),'-i',src,'-frames:v','1','/tmp/fr.png'],check=True)
    return np.asarray(Image.open('/tmp/fr.png').convert('RGB')).astype(int)
mono=Image.open(MONO).convert('RGBA')
overlays=[]  # (png, x, y, t0, t1)
# A) cream square badge in top 20% (present across video)
a=frame(min(3,dur/2)); H,W=a.shape[:2]
reg=a[:int(H*.2)]; br=reg.min(axis=2)>200
lab,n=ndimage.label(br); best=None
for i,sl in enumerate(ndimage.find_objects(lab),1):
    h=sl[0].stop-sl[0].start;w=sl[1].stop-sl[1].start
    if h>W*.05 and 0.8<w/h<1.25 and (lab[sl]==i).mean()>.7 and w<W*.3:
        if not best or w*h>best[2]*best[3]: best=(sl[1].start,sl[0].start,w,h)
if best:
    x,y,w,h=best; s=int(max(w,h)*1.04)
    m=mono.resize((s,s),Image.LANCZOS); R=s+8
    bgc=tuple(int(c) for c in np.median(a[y:y+h, max(0,x-40):x-10].reshape(-1,3),axis=0))
    ring=Image.new('RGBA',(R+12,R+12),(0,0,0,0)); d=ImageDraw.Draw(ring)
    d.rounded_rectangle((0,0,R+11,R+11),radius=int((R+12)*.3),fill=bgc+(255,))
    d.rounded_rectangle((6,6,R+5,R+5),radius=int(R*.29),fill=(245,242,235,110))
    ring.paste(m,(10,10),m); ring.save('/tmp/ovA.png')
    overlays.append(('/tmp/ovA.png',x+w//2-(R+12)//2,y+h//2-(R+12)//2,0,dur))
# B) end card: cream background frames with dark circle logo in top 30%
ts=[round(t,2) for t in np.arange(max(0,dur-5),dur-0.05,0.1)]
cream=[t for t in ts if frame(t)[int(H*.5):int(H*.6),:].mean()>215]
if cream:
    t0=min(cream); f=frame((t0+dur)/2)
    reg=f[:int(H*.35)]; dk=reg.max(axis=2)<120
    ys,xs=np.where(dk)
    if len(xs):
        x0,x1,y0,y1=xs.min(),xs.max(),ys.min(),ys.max(); s=int(max(x1-x0,y1-y0)*1.08)
        bg=tuple(int(c) for c in np.median(f[y0:y1, max(0,x0-60):x0-20].reshape(-1,3),axis=0))
        im=Image.new('RGBA',(s+20,s+20),bg+(255,)); im.paste(mono.resize((s,s),Image.LANCZOS),(10,10),mono.resize((s,s),Image.LANCZOS))
        im.save('/tmp/ovB.png'); cx,cy=(x0+x1)//2,(y0+y1)//2
        overlays.append(('/tmp/ovB.png',cx-(s+20)//2,cy-(s+20)//2,t0-0.05,dur))
print([tuple(map(float,o[1:])) for o in overlays])
if not overlays: sys.exit(3)
cmd=['ffmpeg','-v','error','-y','-i',src]
for o in overlays: cmd+=['-i',o[0]]
fc='';last='0:v'
for k,o in enumerate(overlays,1):
    fc+=f"[{last}][{k}:v]overlay={o[1]}:{o[2]}:enable='between(t,{o[3]},{o[4]})'[v{k}];"; last=f'v{k}'
cmd+=['-filter_complex',fc.rstrip(';'),'-map',f'[{last}]','-map','0:a?','-c:v','libx264','-crf','18','-preset','medium','-pix_fmt','yuv420p','-c:a','copy','-movflags','+faststart',dst]
subprocess.run(cmd,check=True)
