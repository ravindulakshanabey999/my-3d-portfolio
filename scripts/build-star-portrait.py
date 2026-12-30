"""Build public/stars/portrait.bin for app/ArsenalStars.tsx from a photo.

Usage (needs opencv-python and numpy):
    python scripts/build-star-portrait.py path/to/photo.jpg

The numbers below (crop, seed ellipses) fit one photo: a person standing in the
middle, sharp, in front of a blurred background, 1280 x 1600 px. For another
photo, change PHOTO_CROP and SEEDS, run it, and look at star-preview.png.
"""
import struct, sys
import cv2, numpy as np

PHOTO_CROP = (365, 980, 140, 1210)      # x0, x1, y0, y1 of the part that becomes the figure
PERSON_RECT = (380, 980, 150)           # x0, x1, y0: the person is somewhere inside this
SEEDS = [(700, 760, 130, 230), (630, 280, 60, 45), (660, 1300, 120, 200), (610, 420, 35, 30)]  # ellipses that are surely the person
OUT = 'public/stars/portrait.bin'

photo = sys.argv[1] if len(sys.argv) > 1 else 'photo.jpg'
img = cv2.imread(photo)
if img is None: sys.exit(f'cannot read {photo}')
Hh, Ww = img.shape[:2]

# 1. Cut the person out: GrabCut, helped by the fact that the background is out of focus
g0 = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)
focus = cv2.GaussianBlur(np.abs(cv2.Laplacian(cv2.GaussianBlur(g0, (0, 0), 1.2), cv2.CV_32F)), (0, 0), 9)
gc = np.full((Hh, Ww), cv2.GC_PR_BGD, np.uint8)
px0, px1, py0 = PERSON_RECT
gc[py0:, px0:px1] = cv2.GC_PR_FGD
gc[:py0 - 10, :] = cv2.GC_BGD; gc[:, :px0 - 50] = cv2.GC_BGD; gc[:, px1 + 30:] = cv2.GC_BGD
for cx, cy, rx, ry in SEEDS: cv2.ellipse(gc, (cx, cy), (rx, ry), 0, 0, 360, cv2.GC_FGD, -1)
gc[(focus < np.percentile(focus, 35)) & (gc == cv2.GC_PR_FGD)] = cv2.GC_PR_BGD
cv2.grabCut(img, gc, None, np.zeros((1, 65)), np.zeros((1, 65)), 8, cv2.GC_INIT_WITH_MASK)
person = ((gc == cv2.GC_FGD) | (gc == cv2.GC_PR_FGD)).astype(np.uint8)
n, lab, st, _ = cv2.connectedComponentsWithStats(person, 8)
person = (lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
n2, lab2, st2, _ = cv2.connectedComponentsWithStats(1 - person, 8)
for i in range(1, n2):
    if st2[i, cv2.CC_STAT_AREA] < 4000 and st2[i, 0] != 0 and st2[i, 1] != 0: person[lab2 == i] = 1
person = cv2.morphologyEx(person, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
soft = cv2.GaussianBlur(person.astype(np.float32), (0, 0), 2.0)

# 2. Turn the cut-out into stars
rng=np.random.default_rng(7)
X0,X1,Y0,Y1=PHOTO_CROP
img=img[Y0:Y1,X0:X1]; m=soft[Y0:Y1,X0:X1]; H,W=m.shape
g=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY)
L=cv2.createCLAHE(clipLimit=2.0,tileGridSize=(6,8)).apply(g).astype(np.float32)/255
Lb=cv2.GaussianBlur(L,(0,0),1.5)
sx=cv2.Sobel(Lb,cv2.CV_32F,1,0); sy=cv2.Sobel(Lb,cv2.CV_32F,0,1); E=np.hypot(sx,sy); E=np.clip(E/np.percentile(E[m>0.5],97),0,1)
yy=np.arange(H)[:,None]/H
fade=np.clip((1.0-yy)/0.20,0,1)**1.3            # the figure thins out over the lowest fifth
body=(m>0.5)
w=body*(0.10+1.15*Lb**1.6+1.5*E)*fade
def sample(weight,n):
    p=(weight/weight.sum()).ravel(); idx=rng.choice(p.size,size=n,p=p)
    y,x=np.divmod(idx,W); return x+rng.random(n),y+rng.random(n)
pts=[]  # x,y,mag,temp,kind   kind: 0 fill, 1 outline, 2 bright star, 3 dust
# bright stars: strong, well separated points on lit edges
score=(Lb*0.6+E)*body*fade; cand=np.argsort(score.ravel())[::-1][:60000]; chosen=[]
for i in cand:
    y,x=divmod(int(i),W)
    if all((x-a)**2+(y-b)**2>28**2 for a,b in chosen): chosen.append((x,y))
    if len(chosen)>=230: break
for x,y in chosen: pts.append((x,y,1.0,Lb[y,x],2))
# outline: every few pixels along the silhouette
cnts,_=cv2.findContours(body.astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); c=max(cnts,key=len)[:,0,:]
for x,y in c[::3]:
    if y<H-2 and rng.random()<fade[min(y,H-1),0]+0.05: pts.append((x+rng.normal(0,0.8),y+rng.normal(0,0.8),0.55+0.3*rng.random(),0.75,1))
# fill
fx,fy=sample(w,30000)
for x,y in zip(fx,fy):
    l=Lb[int(y),int(x)]; pts.append((x,y,float(np.clip(0.18+0.75*l**1.2+0.25*E[int(y),int(x)],0,1)*(0.7+0.3*rng.random())),float(l),0))
# dust: the lower part of the figure breaks up into loose stars, a little also around the outline
dx,dy=sample(body*np.clip((yy-0.72)/0.28,0,1),1500)
for x,y in zip(dx,dy): pts.append((x+rng.normal(0,26),y+abs(rng.normal(0,34)),0.25+0.5*rng.random(),0.5,3))
for x,y in c[rng.integers(0,len(c),500)]: pts.append((x+rng.normal(0,14),y+rng.normal(0,14),0.15+0.35*rng.random(),0.5,3))
P=np.array(pts,np.float32)
# order: bright stars, outline, then fill and dust shuffled, so a phone can stop early and keep the figure
head=P[P[:,4]>=1][P[P[:,4]>=1][:,4]<3]; rest=P[(P[:,4]==0)|(P[:,4]==3)]; rng.shuffle(rest)
bright=head[head[:,4]==2]; outline=head[head[:,4]==1]; P=np.vstack([bright,outline,rest])
# constellation lines: the silhouette as a polygon, plus short links between neighbouring bright stars
poly=cv2.approxPolyDP(max(cnts,key=len),13,True)[:,0,:]
lines=[]
for i in range(len(poly)):
    a,b=poly[i],poly[(i+1)%len(poly)]
    if max(a[1],b[1])<H*0.9: lines.append((a[0],a[1],b[0],b[1]))
B=bright[:,:2]; used=set()
for i in range(len(B)):
    d=np.hypot(*(B-B[i]).T); d[i]=1e9; j=int(np.argmin(d))
    if d[j]<70 and (j,i) not in used and B[i][1]<H*0.86: used.add((i,j)); lines.append((B[i][0],B[i][1],B[j][0],B[j][1]))
Ln=np.array(lines,np.float32)
MW,MH=96,int(round(96*H/W)); mk=(cv2.resize((m*fade).astype(np.float32),(MW,MH),interpolation=cv2.INTER_AREA)*255).astype(np.uint8)
q=lambda v,s: np.clip(np.round(v/s*65535),0,65535).astype('<u2')
buf=b'STR1'+struct.pack('<IfIHH',len(P),W/H,len(Ln),MW,MH)
body_pts=np.stack([q(P[:,0],W),q(P[:,1]+0,H*1.12),q(P[:,2],1),q(P[:,3],1),P[:,4].astype('<u2')],1).astype('<u2')
buf+=body_pts.tobytes()+np.stack([q(Ln[:,0],W),q(Ln[:,1],H*1.12),q(Ln[:,2],W),q(Ln[:,3],H*1.12)],1).astype('<u2').tobytes()+mk.tobytes()
open(OUT,'wb').write(buf)
print('points',len(P),'bright',len(bright),'outline',len(outline),'lines',len(Ln),'mask',MW,MH,'bytes',len(buf),'aspect',W/H,'crop',W,H)
# preview
S=1.0; can=np.zeros((int(H*1.12),W,3),np.float32)
col=lambda t,mag: np.stack([0.35+0.65*t**2,0.55+0.45*t,1.0*np.ones_like(t)],-1)*mag[:,None]   # BGR-ish cyan/white
for kind,rad in ((0,0),(3,0),(1,1),(2,2)):
    sel=P[P[:,4]==kind]
    for x,y,mag,t,_ in sel:
        xi,yi=int(x),int(y)
        if 0<=xi<W and 0<=yi<can.shape[0]:
            c3=np.array([1.0,0.75+0.25*t,0.45+0.55*t])*mag  # B,G,R
            cv2.circle(can,(xi,yi),rad,c3.tolist(),-1) if rad else can.__setitem__((yi,xi),can[yi,xi]+c3*0.9)
for x1,y1,x2,y2 in Ln: cv2.line(can,(int(x1),int(y1)),(int(x2),int(y2)),(0.5,0.35,0.15),1,cv2.LINE_AA)
can=cv2.GaussianBlur(can,(0,0),0.6)+0.5*cv2.GaussianBlur(can,(0,0),4)
cv2.imwrite('star-preview.png',np.clip(can*255,0,255).astype(np.uint8))
