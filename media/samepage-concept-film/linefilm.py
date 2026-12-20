"""Render the Same Page product film with Cairo and FFmpeg."""
from argparse import ArgumentParser
from contextlib import contextmanager
from functools import cache
from io import BytesIO
from math import cos, pi, sin
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave

import cairo
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import film_config as cfg
from film_config import (
    ALTO, BEAT_COUNT, BEAT_FIRST, BEAT_STEP, BOLT_TIME, BOOK_END, BRIDGE_START,
    COVER_TIME, DEGREES_ON, DURATION, FADER, FLAT_NOTE, FLOWER_LIFT, FOCUS, FPS,
    FRAMES, GATHER, GRID_TITLES, HOME_URL, ICON_IN, INTRO_LENGTH, KEYS_PLAY,
    LOCKUP_SHIFT, LOGO_BEAT, NOTE_CAPTIONS, PART_CAPTION, PITCH_SWEEP, PLAY_CUT,
    PLAY_FIRST, PLAY_STEP, PRACTICE_CUT, PULL_OUT, PUSH_IN, QR_IN, RATE,
    SING_FIRST, SING_STEP, STAR_TIME, TEAM_CAPTION, TEAM_TRANSFER_START, TENOR,
    THEME, TITLE_BEATS, TOOLS_CUT, TOOL_ENTRIES, TUTTI, VOICE_NAMES, VOICES,
    WIDE_CUT,
)

W,H=1280,720
OPENING_MARK=(580,123,120/512)
TITLE_Y=(267,370,476)
PAPER='#fbfaf6'
INK='#064957'
MUTED='#58706d'
RULE='#a5b5af'
SEAM='#d6dfd8'
SAGE='#64906c'
PENCIL='#8c8e90'
PITCH_FEEDBACK='#94605a'
COLORS=(INK,'#b82b65','#c04f0d','#4838be','#4c761d')
STAGE_STEP=W+122
WIDE_SCALE=.345
GRID_CENTERS=((350,205),(930,205),(350,502),(930,502))
GRID_ORIGINS=((-82,91),(1362,94),(-106,612),(640,332))
GRID_PIVOT_Y=(360,371,347,332)


def clamp(a): return max(0.,min(1.,a))
def ease(a):
    a=clamp(a)
    return a*a*(3.-2.*a)
def blend(a,b,x): return a+(b-a)*x


def anim(t,a,b): return ease((t-a)/(b-a))


def resample(points,count=145):
    points=np.asarray(points)
    steps=np.linalg.norm(np.diff(points,axis=0),axis=1)
    length=np.r_[0,np.cumsum(steps)]
    positions=np.linspace(0,length[-1],count)
    return tuple(zip(np.interp(positions,length,points[:,0]),np.interp(positions,length,points[:,1])))


@cache
def rgb(color):
    return tuple(int(color[i:i+2],16)/255 for i in (1,3,5))


@cache
def font(size,face):
    # Titles and explanatory captions use Xiaomi's MiSans, from its official package.
    font_dir=Path(__file__).with_name('fonts')
    fonts={
        'mi-regular':(str(font_dir/'MiSans-Regular.otf'),0),
        'mi-medium':(str(font_dir/'MiSans-Medium.otf'),0),
        'cn':('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',2),
        'bold':('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',2),
        'serif':('/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',2),
        'serifbold':('/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc',2),
        'eng':('/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',0),
        'engbold':('/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',0),
        'mono':('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',0),
        'music':('/usr/share/fonts/truetype/noto/NotoMusic-Regular.ttf',0),
    }
    path,index=fonts[face]
    return ImageFont.truetype(path,size,index=index)


@cache
def type_surface(text,size,face,color,tracking):
    ratio=max(2.,90/size)
    shape=font(round(size*ratio),face)
    boxes=[shape.getbbox(c,anchor='ls') for c in text]
    top=min(y0 for x0,y0,x1,y1 in boxes)
    bottom=max(y1 for x0,y0,x1,y1 in boxes)
    advance=[shape.getlength(c)+tracking*ratio for c in text]
    width=max(2,round(sum(advance)-tracking*ratio+10))
    bitmap=Image.new('RGBA',(width,max(2,bottom-top+10)))
    paint=ImageDraw.Draw(bitmap)
    x=5
    for c,w in zip(text,advance):
        paint.text((x,5-top),c,anchor='ls',font=shape,fill=color)
        x+=w
    output=BytesIO()
    bitmap.save(output,format='PNG')
    output.seek(0)
    return cairo.ImageSurface.create_from_png(output),ratio


@cache
def paper_surface(width,height):
    rng=np.random.default_rng(4386)
    y,x=np.ogrid[-1:1:height*1j,-1:1:width*1j]
    shade=np.minimum(1.,(x*x*.45+y*y*.38))
    grain=rng.normal(0.,.36,(height,width))
    pixels=np.array((251.8,250.8,247.1))[None,None,:]-shade[:,:,None]*np.array((1.05,1.26,1.47))+grain[:,:,None]
    im=Image.fromarray(np.uint8(np.clip(pixels,0,255)),'RGB')
    out=BytesIO();im.save(out,format='PNG');out.seek(0)
    return cairo.ImageSurface.create_from_png(out)


@cache
def mark_surface(part='whole'):
    path=Path(__file__).with_name('assets')/'icon-512.png'
    im=Image.open(path).convert('RGB')
    # Composite the original linework without a white square: use the icon as
    # an ink pass, leaving its nearly-white background transparent.
    values=np.array(im,dtype=np.float64)/255
    light=np.min(values,axis=2)
    opacity=np.clip(1.-light,0,1)
    opacity[np.max(1-values,axis=2)<.045]=0
    if part!='whole':
        # The green stem and petals have less blue than green. The teal book
        # and singers have more blue than green, including along their edges.
        flower=(values[:,:,1]-values[:,:,2]>.006)&(np.arange(im.height)[:,None]>300)
        opacity[~flower if part=='flower' else flower]=0
    hue=1.-(1-values)/np.maximum(opacity,.001)[:,:,None]
    layer=np.dstack((np.clip(hue,0,1),opacity))
    rgba=Image.fromarray(np.uint8(np.clip(layer*255+.5,0,255)),'RGBA')
    out=BytesIO();rgba.save(out,format='PNG');out.seek(0)
    return cairo.ImageSurface.create_from_png(out)


@cache
def home_qr_surface():
    return cairo.ImageSurface.create_from_png(str(Path(__file__).with_name('assets')/'home-qr.png'))


@cache
def sung_phrase():
    with wave.open(str(Path(__file__).with_name('assets')/'sight-singing.wav'),'rb') as wav:
        if (wav.getnchannels(),wav.getsampwidth(),wav.getframerate())!=(1,2,RATE):
            raise ValueError('The sight singing asset must be mono, 16-bit PCM at 48 kHz.')
        return np.frombuffer(wav.readframes(wav.getnframes()),'<i2').astype(float)/32768.


@cache
def sung_pitch():
    # Estimate each note's fundamental from the same recording used in the mix.
    signal=sung_phrase()[::4]
    rate=RATE//4
    window=round(.037*rate)
    curves=[]
    for i,note in enumerate(THEME):
        period=rate/(440*2**((note-69)/12))
        lags=np.arange(round(period*.91),round(period*1.10)+1)
        points=[]
        for elapsed in np.linspace(.023,SING_STEP-.021,24):
            at=round((i*SING_STEP+elapsed)*rate)-window//2
            section=signal[at:at+window]
            corr=np.correlate(section,section,'full')[window-1:]
            lag=lags[np.argmax(corr[lags])]
            denom=corr[lag-1]+corr[lag+1]-2*corr[lag]
            adjustment=.5*(corr[lag-1]-corr[lag+1])/min(denom,-1e-8)
            measured=69+12*np.log2(rate/(440*(lag+np.clip(adjustment,-.5,.5))))
            points.append(((i+elapsed/SING_STEP)/len(THEME),measured))
        curves.append(tuple(points))
    return tuple(curves)


class Brush:
    def __init__(self,ctx):
        self.c=ctx
        ctx.set_line_join(cairo.LINE_JOIN_ROUND)
        ctx.set_line_cap(cairo.LINE_CAP_ROUND)

    @contextmanager
    def move(self,x,y,scale=1.,rotate=0.):
        self.c.save();self.c.translate(x,y)
        self.c.rotate(rotate);self.c.scale(scale,scale)
        try: yield
        finally: self.c.restore()

    @contextmanager
    def opacity(self,alpha):
        self.c.push_group()
        try: yield
        finally:
            self.c.pop_group_to_source();self.c.paint_with_alpha(alpha)

    def color(self,color,alpha=1.): self.c.set_source_rgba(*rgb(color),alpha)

    def path(self,vertices,stroke=None,width=1.8,fill=None,alpha=1.):
        c=self.c;c.new_path()
        for command,*coords in vertices:
            if command=='M': c.move_to(*coords)
            elif command=='L': c.line_to(*coords)
            elif command=='C': c.curve_to(*coords)
            elif command=='Z': c.close_path()
        if fill:
            self.color(fill,alpha)
            if stroke: c.fill_preserve()
            else: c.fill()
        if stroke:
            self.color(stroke,alpha);c.set_line_width(width);c.stroke()

    def line(self,points,color,width=1.5,alpha=1.):
        if len(points)>1:
            self.path([('M',*points[0]),*(('L',*p) for p in points[1:])],color,width,alpha=alpha)

    def dot(self,x,y,r,color,alpha=1.):
        c=self.c;c.new_path();c.arc(x,y,r,0,2*pi);self.color(color,alpha);c.fill()

    def oval(self,x,y,rx,ry,color,width,fill=None,angle=0):
        with self.move(x,y,rotate=angle):
            k=.55228474983
            self.path((('M',rx,0),('C',rx,k*ry,k*rx,ry,0,ry),('C',-k*rx,ry,-rx,k*ry,-rx,0),
                       ('C',-rx,-k*ry,-k*rx,-ry,0,-ry),('C',k*rx,-ry,rx,-k*ry,rx,0),('Z',)),color,width,fill)

    def text(self,x,y,text,size,color=INK,face='cn',align='left',tracking=0.,reveal=1.):
        if reveal<=0.:
            return
        surface,ratio=type_surface(text,size,face,color,tracking)
        width=surface.get_width()/ratio
        offset=width*.5 if align=='center' else width if align=='right' else 0.
        with self.move(x-offset,y-surface.get_height()/(ratio*2),1/ratio):
            self.c.set_source_surface(surface,0,0)
            if reveal>=1.:
                self.c.paint()
            else:
                feather=20*ratio
                edge=blend(-feather,surface.get_width()+feather,reveal)
                mask=cairo.LinearGradient(edge-feather,0,edge+feather,0)
                mask.add_color_stop_rgba(0,1,1,1,1)
                mask.add_color_stop_rgba(1,1,1,1,0)
                self.c.mask(mask)


HEADS=(
    (('M',-10,-51),('C',-34,-43,-36,-12,-22,4),('C',-18,9,-13,12,-7,14),
     ('M',5,-53),('C',23,-51,31,-37,31,-23),('C',32,-6,22,8,9,14)),
    (('M',-7,13),('C',-21,8,-32,-6,-29,-24),('C',-27,-40,-15,-50,1,-50),
     ('C',19,-50,31,-36,30,-18),('C',29,-3,22,8,11,13)),
    (('M',-7,13),('C',-24,6,-31,-7,-29,-24),('C',-26,-43,-13,-51,3,-50),
     ('C',22,-49,32,-36,30,-18),('C',29,-3,22,8,11,13)),
)


PORTRAITS=(
    (1.06,1.02,-.035,0,(('M',-1,-51),('C',-3,-61,2,-67,11,-68))),
    (.95,.97,-.065,1,(('M',-19,-18),('C',-9,-19,2,-26,3,-36),
                      ('M',-27,0),('C',-29,5,-33,6,-35,3))),
    (1.10,.91,.052,2,(('M',3,-50),('C',1,-61,12,-67,20,-61),('C',27,-57,26,-51,22,-47))),
    (.98,1.04,.037,1,(('M',-23,-28),('C',-14,-27,-6,-31,-1,-39),
                      ('C',5,-31,13,-27,23,-29))),
    (1.05,1.06,-.036,2,(('M',-24,-31),('C',-13,-29,-6,-33,-3,-43),
                       ('C',4,-37,13,-39,20,-42),('M',-27,-3),('C',-28,1,-31,2,-34,1))),
    (.92,1.08,.058,2,(('M',-2,-50),('C',-8,-58,-3,-64,3,-62),
                      ('C',9,-61,10,-55,5,-52),('M',8,-47),('C',17,-41,23,-42,26,-44))),
    (1.06,.94,-.054,1,(('M',-24,-30),('C',-11,-27,-7,-35,0,-40),
                      ('C',4,-35,10,-33,21,-35))),
    (.96,1.00,.075,2,(('M',-25,-34),('C',-19,-37,-12,-37,-7,-33),
                      ('C',-3,-43,6,-46,12,-42),('C',16,-38,22,-37,26,-40))),
    (1.03,.93,-.074,1,(('M',-15,-47),('C',-23,-51,-32,-47,-33,-39),('C',-34,-34,-31,-30,-27,-29),
                       ('M',2,-43),('C',8,-35,17,-30,26,-33))),
)


def portrait(g,role,variation,phase):
    color=COLORS[role]
    g.path((('M',-7,14),('C',-25,18,-34,32,-36,46),('M',9,14),('C',27,18,36,31,37,46)),color,2.94)
    width,height,angle,kind,hair=PORTRAITS[variation]
    with g.move(0,0,rotate=angle):
        g.c.scale(width,height)
        g.path(HEADS[kind],color,3.03)
        g.path(hair,color,2.35)
        eyes=(('M',-14,-25),('C',-12,-21,-8,-21,-6,-25),('M',8,-25),('C',10,-21,14,-21,16,-25))
        g.path(eyes,color,2.02)
        if variation==4:
            for x in (-10,12): g.oval(x,-23,8.2,6.7,color,1.32)
            g.line(((-2,-24),(4,-24)),color,1.30)
        mouth=6.2+.47*sin(phase*4.+role*.8+variation*.43)
        g.oval(1,-7,4.3,mouth,color,1.92)


# The head margin leaves room for personal reminders on every copy of the score.
BOOK=(('M',-60,30),('C',-62,26,-59,24,-55,23),('C',-37,20,-15,24,0,34),
      ('C',17,25,37,20,55,23),('C',59,23,63,25,61,30),('L',55,76),
      ('C',54,79,52,81,48,80),('C',31,77,15,81,3,88),('C',1,89,-1,89,-3,88),
      ('C',-15,81,-31,77,-48,80),('C',-52,81,-54,79,-55,76),('Z',))


# Parallel placement on the page turns one person's annotation into a readable comparison.
ROUND=tuple((31-22*cos(2*pi*j/106),61.2-8.0*sin(2*pi*j/106)+.65*cos(j*.148)) for j in range(107))
A_CURVE=tuple((-45+33*j/72,55.5-7.0*sin(pi*j/72)+.5*j/72) for j in range(73))
T_LINE=tuple((-46+36*j/72,67.5+3.9*sin(pi*j/72)-1.3*j/72) for j in range(73))
PART_NOTES={2:(ALTO,A_CURVE,3),3:(TENOR,T_LINE,4)}
STAR=resample(tuple((-32+sin(i*pi/5)*(11.8 if i%2==0 else 5.0),
                      39-cos(i*pi/5)*(11.8 if i%2==0 else 5.0)) for i in range(11)),96)
BOLT=resample(((-30,27),(-44,40),(-33,40),(-38,50),(-20,35),(-30,35),(-26,28)),96)
# The outer singers received the earlier section marks and now write in their own copies.
PERSONAL_NOTES={2:(STAR_TIME,STAR),5:(BOLT_TIME,BOLT)}
SINGER_SCALE=.89
CONDUCTOR=(640.,453.,1.33)
SCORE_WIDTH=1.24
SCORE_HEIGHT=1.30
SCORE_TOP=31.
BOOK_TOP=36.


def score_point(x,y):
    return x*SCORE_WIDTH,SCORE_TOP+(y-BOOK_TOP)*SCORE_HEIGHT


def receipt(t,first):
    return anim(t,first-.025,first+.065)*(1-anim(t,first+.11,first+.37))


def book(g,role,global_mark=0.,local_mark=0.,global_hit=1.,local_hit=0.):
    tint=COLORS[role]
    g.path(BOOK,tint,2.46,fill=PAPER)
    g.path((('M',0,34),('L',0,77)),tint,1.41,alpha=.83)
    for i in range(5):
        yy=56+2.6*i
        g.path((('M',-48,yy-2),('C',-33,yy-4,-20,yy-2,-8,yy+2),
                ('M',8,yy+2),('C',20,yy-2,33,yy-4,48,yy-2)),RULE,.55,alpha=.80)
    for i,(x,y) in enumerate(((-42,58),(-31,55.5),(-20,57.7),(16,58),(27,55.8),(39,59.0))):
        if i%3==2:y+=1.1
        g.oval(x,y,2.18,1.36,INK,.0,INK,-.31)
        g.line(((x+1.86,y-1),(x+1.86,y-7.2)),INK,.78)
    if global_mark>0:
        trace=ROUND[:max(2,round(len(ROUND)*global_mark))]
        if global_hit<1.:
            with g.move(31,61.2,1.+.34*global_hit):
                with g.move(-31,-61.2):
                    g.line(trace,INK,2.9,.48*(1-global_hit))
        g.line(trace,INK,2.54+.64*(1-global_hit))
    if local_mark>0:
        line=PART_NOTES[role][1]
        trace=line[:max(2,round(len(line)*local_mark))]
        if local_hit:
            g.line(trace,tint,7.1,local_hit*.24)
        g.line(trace,tint,2.30+local_hit*.65)


def writer(g,t,span,trace,color,handle_y=-20.):
    appear=anim(t,span[0]-.14,span[0]+.04)*(1-anim(t,span[1]-.01,span[1]+.22))
    if appear<=0: return
    s=anim(t,span[0],span[1]);x,y=trace[round(s*(len(trace)-1))]
    y-=2.7*(1-appear)
    g.line(((x,y),(x+18,y+handle_y)),color,2.1,appear)
    g.line(((x+15,y+.83*handle_y),(x+19,y+1.05*handle_y)),color,3.5,appear)
    g.dot(x,y,1.1,color,appear)


def singer(g,x,y,k,role,index,t,global_mark,local_mark=0.,pen=None,global_hit=1.,local_hit=0.,personal=None):
    with g.move(x,y,k):
        portrait(g,role,index,t)
        with g.move(0,SCORE_TOP):
            g.c.scale(SCORE_WIDTH,SCORE_HEIGHT)
            g.c.translate(0,-BOOK_TOP)
            book(g,role,global_mark,local_mark,global_hit,local_hit)
            if pen:
                span,trace=pen
                writer(g,t,span,trace,COLORS[role])
            if personal:
                span,trace=personal
                length=round(anim(t,*span)*len(trace))
                g.line(trace[:length],PENCIL,3.15)
                writer(g,t,span,trace,PENCIL,handle_y=9.)


# Equal angular steps on one circle keep the eight singers evenly spaced.
ARC_RADIUS=630
ARC_STEP=.265
SEATS=tuple((640+ARC_RADIUS*sin(a),181+ARC_RADIUS*(1-cos(a)))
            for a in ((i-3.5)*ARC_STEP for i in range(8)))


def label(g,main,sub=None,x=97,y=96):
    g.text(x,y,main,49,INK,'mi-medium',tracking=.55)
    if sub:
        g.text(x+2,y+54,sub,21,MUTED,'mi-regular',tracking=1.05)


def camera(t,forced=False):
    focus=0. if forced else anim(t,*FOCUS)
    author=0. if forced else anim(t,*PUSH_IN)*(1-anim(t,*PULL_OUT))
    wide_zoom=blend(1.,2.69,author)
    wide_y=blend(346.,376.,author)
    # The same measure stays in view from the group to the conductor and back.
    mark_y=blend(544.,503.,author)
    wide_look=544.-(mark_y-wide_y)/wide_zoom
    zoom=blend(wide_zoom,1.76,focus)
    look_y=blend(wide_look,184.,focus)
    position_y=blend(wide_y,319.,focus)
    angle=-.019*author+.020*sin(pi*focus)
    return focus,zoom,look_y,position_y,angle


def section_mark(index,role,t,forced):
    if role not in PART_NOTES:
        return 0.,None
    span,trace,author=PART_NOTES[role]
    if forced:
        return 1.,None
    if index==author:
        return anim(t,span[0],span[1]),(span,trace)
    return anim(t,span[2],span[2]+.20),None


def section_transfer(g,t,role,span,author):
    start,arrive=span[1]+.038,span[2]
    if not start<t<arrive+.15:
        return
    teammate=author-1 if author%2 else author+1
    side=1 if teammate>author else -1
    x,y=SEATS[author]
    tx,ty=SEATS[teammate]
    dx,dy=score_point(55,55)
    x+=side*SINGER_SCALE*dx
    tx-=side*SINGER_SCALE*dx
    y+=SINGER_SCALE*dy
    ty+=SINGER_SCALE*dy
    transfer(g,t,start,arrive,(x,y),(tx,ty),COLORS[role])


def transfer(g,t,start,arrive,origin,target,tint,bend=12.,width=2.4,radius=5.15):
    alpha=anim(t,start,start+.07)*(1-anim(t,arrive,arrive+.15))
    progress=anim(t,start,arrive)
    x,y=origin
    tx,ty=target
    points=[(blend(x,tx,u),blend(y,ty,u)-bend*sin(pi*u))
            for u in np.linspace(0,progress,27)]
    g.line(points,tint,width,.59*alpha)
    g.dot(*points[-1],radius,tint,.94*alpha)


def team_transfer(g,t):
    start,arrive=TEAM_TRANSFER_START,TUTTI[2]
    if not start<t<arrive+.15:
        return
    # Fan out from the two edges of the conductor's score, behind the singers.
    dx,dy=score_point(59,54)
    landing_x,landing_y=score_point(29,85)
    for i,(x,y) in enumerate(SEATS):
        side=-1 if i<4 else 1
        origin=(640+side*1.33*dx,453+1.33*dy)
        target=(x+SINGER_SCALE*landing_x,y+SINGER_SCALE*landing_y)
        transfer(g,t,start,arrive,origin,target,INK,bend=18.,width=1.8,radius=5.15)


def section_labels(g,t,focus,zoom):
    appear=anim(t,*TEAM_CAPTION[:2])
    if not appear:
        return
    until_personal=1-anim(t,PART_CAPTION[2]+.04,STAR_TIME[0]-.13)
    outer_fade=1-anim(focus,.12,.45)
    size=blend(29,34,focus)/zoom
    for i,name in enumerate(VOICE_NAMES):
        opacity=appear*(until_personal if i+1 in PART_NOTES else outer_fade)
        if opacity:
            x0,y0=SEATS[i*2]
            x1,y1=SEATS[i*2+1]
            with g.opacity(opacity):
                g.text((x0+x1)/2,min(y0,y1)-75,name,size,COLORS[i+1],'mi-medium','center',.7/zoom)


def ensemble(g,t,head=True,forced=False,conductor=True):
    focus,zoom,look_y,position_y,angle=camera(t,forced)
    hold=1-anim(focus,.47,.93)
    arrived=float(forced or t>=TUTTI[2])
    hit=1. if forced else anim(t,TUTTI[2],TUTTI[2]+.40)
    with g.move(640,position_y,zoom,angle):
        with g.move(-640,-look_y):
            if not forced:
                team_transfer(g,t)
            for i,(x,y) in enumerate(SEATS):
                role=i//2+1
                if role in PART_NOTES:
                    local,pen=section_mark(i,role,t,forced)
                    span,_,_=PART_NOTES[role]
                    part_hit=0. if forced else receipt(t,span[1]+.065 if pen else span[2]+.12)
                    personal=None if forced else PERSONAL_NOTES.get(i)
                    singer(g,x,y,SINGER_SCALE,role,i+1,t,arrived,local,pen,hit,part_hit,personal)
                elif hold>0.:
                    with g.opacity(hold):
                        singer(g,x,y,SINGER_SCALE,role,i+1,t,arrived,global_hit=hit)
            if hold>0. and conductor:
                with g.opacity(hold):
                    who=1. if forced else anim(t,TUTTI[0],TUTTI[1])
                    singer(g,*CONDUCTOR,0,0,t,who,pen=(TUTTI,ROUND) if not forced else None)
            if not forced:
                for role,(span,_,author) in PART_NOTES.items():
                    section_transfer(g,t,role,span,author)
            if head and not forced:
                section_labels(g,t,focus,zoom)
    if head:
        for span,copy in NOTE_CAPTIONS:
            visible=anim(t,*span[:2])*(1-anim(t,*span[2:]))
            if visible>0:
                with g.opacity(visible):
                    g.text(640,644,copy,47,INK,'mi-medium','center',1.)


def staff(g,x,y,w,space,notes,bass=False,octave_down=False,head_colors=None):
    for row in range(5):
        yy=y+row*space
        g.line(((x,yy),(x+w,yy)),RULE,.90)
    inset=4.4*space+5
    span=w-inset
    for mark in (0,.5,1):
        px=x+inset+span*mark if mark else x
        g.line(((px,y),(px,y+4*space)),RULE,.91)
    g.text(x+space*.23,y+space*1.94,'𝄢' if bass else '𝄞',space*3.25,INK,'music')
    if octave_down:
        g.text(x+space*1.74,y+space*5.4,'8',space*.94,INK,'eng','center')
    diatonic=(0,0,1,1,2,3,3,4,4,5,5,6)
    def degree(midi): return diatonic[midi%12]+7*(midi//12)
    bottom=degree(43 if bass else 52 if octave_down else 64)
    pts=[]
    for i,midi in enumerate(notes):
        d=degree(midi)-bottom
        px=x+inset+span*(i+.5)/len(notes)
        py=y+space*(4-d*.5)
        color=head_colors[i] if head_colors else INK
        if d<0: ledgers=range(-2,d-1,-2)
        else: ledgers=range(10,d+1,2)
        for ledger in ledgers:
            yy=y+space*(4-ledger/2)
            g.line(((px-space*.82,yy),(px+space*.82,yy)),color,.98)
        g.oval(px,py,space*.58,space*.33,color,.0,color,-.36)
        stem=-1 if d>4 else 1
        sx=px+stem*space*.51
        g.line(((sx,py),(sx,py-stem*space*2.90)),color,max(.95,space*.118))
        pts.append((px,py))
    return pts


def level(i,t):
    return blend(.48,.94,anim(t,*FADER)) if i==2 else .48


def playback(g,t,head=True):
    if head: label(g,cfg.PLAY_TITLE,x=154,y=120)
    q=clamp((t-PLAY_FIRST)/(PLAY_STEP*8))
    live=8*q
    active=t>=PLAY_FIRST
    xmin,width=176,644
    lift=anim(t,*FADER)
    degrees=anim(t,*DEGREES_ON)
    if lift:
        g.line(((145,388),(811,388)),COLORS[3],64,.075*lift)
    inset=4.4*9.15+5
    cell=(width-inset)/len(VOICES[0])
    pos=blend(xmin+inset+cell*.5,xmin+width-cell*.5+31,clamp((live-.14)/7.87))
    for i,voice in enumerate(VOICES):
        y=206+i*82
        if active:
            g.line(((pos,y-7),(pos,y+43)),INK,1.68,.72)
        g.text(155,y+18,VOICE_NAMES[i],23,COLORS[i+1],'engbold','right')
        tone=[INK]*len(voice)
        if active:tone[min(7,int(live))]=COLORS[i+1]
        coords=staff(g,xmin,y,width,9.15,voice,bass=i==3,octave_down=i==2,head_colors=tone)
        for j,((px,_),midi) in enumerate(zip(coords,voice)):
            reveal=anim(t,DEGREES_ON[0]+j*.067,DEGREES_ON[0]+j*.067+.16)
            if reveal:
                # This example score is in C major, without chromatic notes.
                degree=(0,2,4,5,7,9,11).index(midi%12)+1
                with g.opacity(reveal):
                    g.text(px,y+62+4*(1-reveal),str(degree),21,COLORS[i+1],
                           'mi-medium','center')
    g.line(((160,563),(810,563)),SEAM,1.55)
    px=blend(195,810,q)
    g.line(((195,563),(px,563)),INK,2.0,.9)
    g.dot(px,563,3.4,INK)
    if 0<q<1:
        for x in (172,178):g.line(((x,558),(x,568)),INK,1.45)
    else:
        g.path((('M',169,558),('L',169,568),('L',179,563),('Z',)),INK,1.2)
    g.line(((847,190),(847,502)),SEAM,1.16)
    g.text(875,185,cfg.DEGREES_LABEL,30,INK,'mi-medium')
    g.line(((1071,185),(1110,185)),INK,17,.13+.48*degrees)
    g.dot(blend(1074,1107,degrees),185,7.2,INK,.39+.61*degrees)
    if degrees:
        with g.opacity(degrees):
            g.text(881,219,'1 = C',21,MUTED,'mi-regular','left',.55)
    g.text(875,274,cfg.LEVELS_LABEL,25,INK,'mi-regular')
    for i in range(4):
        y=321+55*i
        color=COLORS[i+1]
        raised=lift if i==2 else 0.
        g.text(948,y-1,VOICE_NAMES[i],22+round(3*raised),color,'engbold','right')
        g.line(((970,y),(1128,y)),SEAM,2.2)
        x=blend(970,1128,level(i,t))
        g.line(((970,y),(x,y)),color,2.7+2.*raised)
        g.oval(x,y,6.3+2.7*raised,6.3+2.7*raised,color,1.9+raised,color if raised>.5 else PAPER)


def pitch_curve(u):
    return (.27+.34*ease((u-.21)/.13)+.13*ease((u-.46)/.16)-.35*ease((u-.74)/.19)
            +.016*sin(u*174*.29)+.006*sin(u*174*.75))


def graph(g,x,y,w,h,t,mode,trace=True):
    for i in range(4):
        yy=y+h*i/3
        g.line(((x,yy),(x+w,yy)),SEAM,.95)
    for i in range(1,5):
        px=x+w*i/5
        g.line(((px,y),(px,y+h)),SEAM,.75,.70)
    if mode=='practice':
        q=clamp((t-SING_FIRST)/(SING_STEP*len(THEME)))
        for i,n in enumerate(THEME):
            px=x+w*i/len(THEME);py=y+h-(n-62)/10*h
            g.line(((px+2,py),(px+w/len(THEME)-4,py)),SAGE,1.35,.54)
        for i,curve in enumerate(sung_pitch()):
            visible=[(x+w*u,y+h-h*(n-62)/10) for u,n in curve if u<=q]
            g.line(visible,PITCH_FEEDBACK if i==FLAT_NOTE else INK,3.1)
    elif trace:
        q=anim(t,*PITCH_SWEEP)
        curve=[]
        for j in range(round(q*175)):
            u=j/174
            curve.append((x+w*u,y+h-h*pitch_curve(u)))
        if curve:
            g.line(curve,SAGE,2.8)
            g.dot(*curve[-1],3.1,SAGE)


PRACTICE_GRAPH=(204,347,872,158)


def practice(g,t,full=True):
    if full:
        g.text(216,139,cfg.PRACTICE_TITLE,43,INK,'mi-medium')
    q=clamp((t-SING_FIRST)/(SING_STEP*8))
    error_in=anim(t,SING_FIRST+SING_STEP*FLAT_NOTE+.13,SING_FIRST+SING_STEP*FLAT_NOTE+.28)
    current=min(7,int(8*q)) if q>0 else -1
    inks=[PITCH_FEEDBACK if i==FLAT_NOTE and error_in else SAGE if i<current else INK for i in range(8)]
    x,_,w,_=PRACTICE_GRAPH
    notes=staff(g,x,239,w,13.,THEME,head_colors=inks)
    if 0<q<1:
        x=notes[current][0]
        g.line(((x,222),(x,306)),INK,1.65,.74)
    if error_in:
        x,y=notes[FLAT_NOTE]
        with g.opacity(error_in):
            g.oval(x,y,14.5,13,PITCH_FEEDBACK,2.35)
            g.line(((x,y-17),(x,y-35)),PITCH_FEEDBACK,1.75)
            g.text(x,y-54,cfg.PITCH_LABEL,38,PITCH_FEEDBACK,'mi-medium','center')
    graph(g,*PRACTICE_GRAPH,t,'practice')


TOOL_POSITIONS=(114,384,654,924)
PITCH_PANEL=(654,308,224,85)


def keyboard_tool(g,t):
    active=anim(t,KEYS_PLAY,KEYS_PLAY+.045)*(1-anim(t,KEYS_PLAY+.19,KEYS_PLAY+.31))
    for i in range(7):
        x=i*31.
        g.path((('M',x,312),('L',x+31,312),('L',x+31,402),('L',x,402),('Z',)),
               RULE,1.15,fill=PAPER)
        if i in (0,2,4) and active:
            with g.opacity(active):
                g.path((('M',x+1,313),('L',x+30,313),('L',x+30,401),('L',x+1,401),('Z',)),
                       fill='#bfd6ca')
    for i in (0,1,3,4,5):
        x=i*31.+21
        g.path((('M',x,312),('L',x+20,312),('L',x+20,367),('L',x,367),('Z',)),
               fill=INK)


def glossary_tool(g,t):
    g.text(0,330,'legato',38,INK,'mi-medium',tracking=.6)
    g.line(((1,360),(187,360)),SEAM,1.25)
    reveal=anim(t,TOOL_ENTRIES[1]+.18,TOOL_ENTRIES[1]+.36)
    g.text(0,389,'连贯',25,MUTED,'mi-regular',reveal=reveal)


def pitch_tool(g,t,trace=True):
    _,y,w,h=PITCH_PANEL
    q=anim(t,*PITCH_SWEEP)
    graph(g,0,y,w,h,t,'pitch',trace)
    if q:
        g.text(222,293,'A4',23,SAGE,'mi-medium','right',.45)


def metronome_tool(g,t):
    g.text(0,340,'120',48,INK,'eng')
    g.text(94,348,'BPM',19,MUTED,'eng','left',1.05)
    elapsed=t-BEAT_FIRST
    beat=int(elapsed/BEAT_STEP) if elapsed>=0 else -1
    for i in range(4):
        x=11+54*i;y=395
        active=i==beat and 0<=beat<BEAT_COUNT
        radius=5.9 if i==0 else 4.4
        if active:
            g.dot(x,y,radius+2.0,INK)
        else:
            g.oval(x,y,radius,radius,SAGE,1.55)


def tools_stage(g,t,head=True,pitch_trace=True):
    if head:
        g.text(114,149,cfg.TOOLS_TITLE,42,INK,'mi-medium')
    panels=zip(cfg.TOOL_LABELS,(keyboard_tool,glossary_tool,
                               lambda g,t:pitch_tool(g,t,pitch_trace),metronome_tool))
    exits=(*TOOL_ENTRIES[1:],BEAT_FIRST+BEAT_STEP+.035)
    for x,(title,draw),enter,leave in zip(TOOL_POSITIONS,panels,TOOL_ENTRIES,exits):
        appear=anim(t,enter,enter+.21)
        if appear:
            focus=anim(t,enter+.03,enter+.16)*(1-anim(t,leave-.095,leave))
            with g.opacity(appear):
                with g.move(x,17*(1-appear)):
                    tool_card(g,focus)
                    g.text(0,254,title,30,INK,'mi-medium')
                    draw(g,t)


def tool_card(g,focus):
    outline=(('M',-4,211),('L',233,211),('C',241,211,245,215,245,223),
             ('L',245,426),('C',245,434,241,438,233,438),('L',-4,438),
             ('C',-12,438,-16,434,-16,426),('L',-16,223),
             ('C',-16,215,-12,211,-4,211),('Z',))
    g.path(outline,SEAM,1.2,fill='#ffffff')
    if focus:
        with g.opacity(focus):
            g.path(outline,'#789b8c',1.75,fill='#edf3ed')

ICON_SIZE=324
ICON_TOP=112
ICON_LEFT=(W-ICON_SIZE)/2
ICON_SCALE=ICON_SIZE/512


def sample_cubics(cubics):
    points=[]
    for p,q,r,s in cubics:
        for u in np.linspace(0,1,24,endpoint=False):
            v=1-u
            points.append(tuple(v**3*a+3*v*v*u*b+3*v*u*u*c+u**3*d for a,b,c,d in zip(p,q,r,s)))
    return (*points,cubics[-1][-1])


@cache
def outline(side):
    if side=='left':
        cubics=(((259,320),(209,293),(137,277),(82,279)),
                ((82,279),(62,280),(51,284),(54,293)),
                ((54,293),(61,326),(71,363),(79,392)),
                ((79,392),(81,402),(87,403),(93,402)),
                ((93,402),(139,393),(203,405),(251,432)),
                ((251,432),(254,433),(256,434),(259,434)))
    else:
        cubics=(((259,320),(314,293),(390,277),(444,281)),
                ((444,281),(458,281),(467,287),(464,296)),
                ((464,296),(456,332),(448,364),(440,392)),
                ((440,392),(439,401),(434,403),(425,402)),
                ((425,402),(380,393),(314,405),(267,432)),
                ((267,432),(264,433),(262,434),(259,434)))
    return sample_cubics(cubics)


def wide_point(stage,x,y):
    cx,cy=GRID_CENTERS[stage]
    return cx+WIDE_SCALE*(x-640),cy+WIDE_SCALE*(y-GRID_PIVOT_Y[stage])


def icon_point(x,y):
    return ICON_LEFT+x*ICON_SCALE,ICON_TOP+y*ICON_SCALE


@cache
def book_paths():
    # Lift real marks from their positions in the wide shot so each stroke stays visible.
    circle=[]
    for x,y in ROUND:
        x,y=score_point(x,y)
        circle.append(wide_point(0,640+1.33*x,453+1.33*y))
    score=(wide_point(1,817,388.3),wide_point(1,176,388.3))
    x,y,w,h=PRACTICE_GRAPH
    sung=[wide_point(2,x+w*u,y+h-h*(note-62)/10) for u,note in sung_pitch()[FLAT_NOTE]]
    crease=(icon_point(259,320),icon_point(259,377))
    return (
        (resample(circle),resample(crease),INK,-54),
        (resample(score),resample([icon_point(*p) for p in outline('right')]),COLORS[3],-34),
        (resample(sung),resample([icon_point(*p) for p in outline('left')]),PITCH_FEEDBACK,12),
    )


@cache
def flower_paths():
    # Trace the stem and the five petals from the brand raster in its native coordinates.
    hub=(389.5,350.5)
    upper=((hub,(399,344),(412,343),(417,335)),
           ((417,335),(424,319),(408,314),(395.6,338.2)))
    cubics=(((213,388.6),(275,408),(325,344),hub),
            (hub,(370,342),(365,331),(370.4,321.7)),
            ((370.4,321.7),(378,310),(393,319),hub),
            *upper,*(tuple(reversed(segment)) for segment in reversed(upper)),
            (hub,(403,345),(422,345),(422.5,355.5)),
            ((422.5,355.5),(422,368),(407,369),hub),
            (hub,(395,357),(407,374),(398,381)),
            ((398,381),(389,386),(381,375),hub),
            (hub,(385,361),(380,374),(370,375)),
            ((370,375),(361,378),(359,368),(371.5,358.4)))
    end=resample([icon_point(*p) for p in sample_cubics(cubics)],290)
    x,y,w,h=PITCH_PANEL
    start=resample([wide_point(3,x+w*u,y+h-h*pitch_curve(u)) for u in np.linspace(0,1,175)],290)
    return np.array(start),np.array(end)


def pitch_to_flower(g,t):
    if t<FLOWER_LIFT or t>=ICON_IN+.46:
        return
    handoff=anim(t,BOOK_END-.035,ICON_IN+.155)
    if handoff<1:
        fly=anim(t,FLOWER_LIFT,BOOK_END)
        shape=anim(t,FLOWER_LIFT+.04,BOOK_END-.17)
        start,end=flower_paths()
        delta=(end-start).mean(axis=0)
        origin=start+delta*fly
        stroke=origin+(end-start-delta)*shape
        stroke[:,1]+=18*sin(pi*fly)
        width=blend(2.8*WIDE_SCALE,2.65,shape)
        g.line(stroke,SAGE,width,1-handoff)
        g.dot(*stroke[-1],3.1*WIDE_SCALE,SAGE,1-shape)
    if handoff:
        with g.move(ICON_LEFT,ICON_TOP,ICON_SCALE):
            g.c.set_source_surface(mark_surface('flower'),0,0)
            g.c.paint_with_alpha(handoff)


def closing(g,t):
    pull=anim(t,*WIDE_CUT)
    remain=1-anim(t,GATHER+.18,BOOK_END-.08)
    if remain>0:
        scenes=(lambda:ensemble(g,2.,False,True),lambda:playback(g,PRACTICE_CUT[0],False),
                lambda:practice(g,TOOLS_CUT[0],False),
                lambda:tools_stage(g,WIDE_CUT[0],pull<.74,t<FLOWER_LIFT))
        arriving=anim(t,WIDE_CUT[0]+.08,WIDE_CUT[1]-.09)
        for i,(draw,(cx,cy),(x0,y0),pivot) in enumerate(zip(scenes,GRID_CENTERS,GRID_ORIGINS,GRID_PIVOT_Y)):
            active=i==3
            alpha=remain if active else remain*arriving
            if alpha:
                scale=blend(1. if active else .43,WIDE_SCALE,pull)
                with g.move(blend(x0,cx,pull),blend(y0,cy,pull),scale):
                    with g.move(-640,-pivot),g.opacity(alpha):
                        draw()
    titles=anim(t,WIDE_CUT[1]-.08,WIDE_CUT[1]+.13)*(1-anim(t,GATHER+.09,GATHER+.47))
    if titles>0:
        with g.opacity(titles):
            g.line(((640,105),(640,615)),SEAM,1.25,.87)
            g.line(((145,362),(1135,362)),SEAM,1.25,.87)
            for (cx,cy),title in zip(GRID_CENTERS,GRID_TITLES):
                g.text(cx,cy+111,title,32,INK,'mi-medium','center',1.25)
    with g.move(-226*anim(t,*LOCKUP_SHIFT),0):
        brand(g,t)
    qr_in=anim(t,*QR_IN)
    if qr_in:
        with g.opacity(qr_in):
            with g.move(890+19*(1-qr_in),0):
                homepage_card(g)


def brand(g,t):
    reveal=anim(t,ICON_IN,ICON_IN+.46)
    accent=anim(t,WIDE_CUT[1]-.05,GATHER+.13)*(1-anim(t,ICON_IN+.15,ICON_IN+.40))
    if accent:
        for i,(start,end,color,arc) in enumerate(book_paths()):
            q=anim(t,GATHER+.033*i,BOOK_END)
            lift=arc*sin(pi*q)
            stroke=[(blend(x1,x2,q),blend(y1,y2,q)+lift)
                    for (x1,y1),(x2,y2) in zip(start,end)]
            width=blend(4.25,2.72,q)+2.0*sin(pi*q)
            g.line(stroke,INK,width,accent*q)
            if q<1.:
                g.line(stroke,color,width,accent*(1-q))
    pitch_to_flower(g,t)
    if reveal>0:
        with g.move(ICON_LEFT,ICON_TOP,ICON_SCALE):
            # Continue the page motion upward through the official linework.
            edge=blend(485.,-68.,reveal)
            mask=cairo.LinearGradient(0,edge-58,0,edge+73)
            mask.add_color_stop_rgba(0,1,1,1,0)
            mask.add_color_stop_rgba(1,1,1,1,1)
            g.c.set_source_surface(mark_surface('body' if reveal<1. else 'whole'),0,0)
            g.c.mask(mask)
    wordmark=anim(t,ICON_IN+.25,ICON_IN+.66)
    if wordmark>0:
        with g.opacity(wordmark):
            g.text(640,450+6*(1-wordmark),cfg.PRODUCT_NAME,76,INK,'serifbold','center',5.1)
            g.text(640,511+6*(1-wordmark),cfg.PRODUCT_EN,29,MUTED,'eng','center',2.25)
    descriptor=anim(t,ICON_IN+.53,ICON_IN+.96)
    if descriptor>0:
        with g.opacity(descriptor):
            g.text(640,580,cfg.PRODUCT_LINE,34,INK,'mi-regular','center',2.)


def homepage_card(g):
    # Give the dark teal QR modules a plain square quiet zone inside the card.
    g.path((('M',-120,224),('L',120,224),('C',129,224,134,229,134,238),
            ('L',134,474),('C',134,483,129,488,120,488),('L',-120,488),
            ('C',-129,488,-134,483,-134,474),('L',-134,238),
            ('C',-134,229,-129,224,-120,224),('Z',)),SEAM,1.45,fill='#ffffff')
    code=home_qr_surface()
    scale=6
    with g.move(-code.get_width()*scale/2,356-code.get_height()*scale/2,scale):
        g.c.set_source_surface(code,0,0)
        g.c.get_source().set_filter(cairo.FILTER_NEAREST)
        g.c.paint()
    g.text(0,539,cfg.QR_LABEL,30,INK,'mi-medium','center',1.05)
    g.text(0,578,HOME_URL,22,MUTED,'eng','center',.6)


def travel(g,t,span,left,right):
    progress=anim(t,*span)
    with g.move(-STAGE_STEP*progress,20*sin(pi*progress)):
        left()
        with g.move(STAGE_STEP,0):
            right()


def title_card(g,t):
    show_mark=anim(t,LOGO_BEAT,LOGO_BEAT+.27)
    if show_mark:
        x,y,scale=OPENING_MARK
        with g.move(x,y+4*(1-show_mark),scale):
            g.c.set_source_surface(mark_surface(),0,0)
            g.c.paint_with_alpha(show_mark)

    with g.opacity(1-anim(t,2.44,BRIDGE_START)):
        g.text(640,TITLE_Y[0],cfg.INTRO_COPY[0],39,MUTED,'mi-regular','center',1.95,
               reveal=anim(t,TITLE_BEATS[0],.49))
        g.text(640,TITLE_Y[1],cfg.INTRO_COPY[1],72,INK,'mi-medium','center',1.4,
               reveal=anim(t,TITLE_BEATS[1],1.04))
        g.text(640,TITLE_Y[2],cfg.INTRO_COPY[2],45,INK,'mi-regular','center',1.7,
               reveal=anim(t,TITLE_BEATS[2],1.58))


@cache
def opening_book_paths():
    # Flatten the existing score border so both leaves land on the drawn book.
    scratch=cairo.RecordingSurface(cairo.CONTENT_COLOR_ALPHA,None)
    context=cairo.Context(scratch)
    context.set_tolerance(.045)
    Brush(context).path(BOOK)
    rim=tuple(point for op,point in context.copy_path_flat() if op==cairo.PATH_LINE_TO)
    top=rim.index((0.,34.))
    bottom=max(range(len(rim)),key=lambda i:rim[i][1])
    right=rim[top:bottom+1]
    left=tuple(reversed(rim[bottom:]+((-60.,30.),)+rim[:top+1]))

    mx,my,ms=OPENING_MARK
    cx,cy,cs=CONDUCTOR
    pairs=[]
    for source,target in ((outline('left'),left),(outline('right'),right),
                          (((259,320),(259,377)),((0,34),(0,77)))):
        start=[(mx+x*ms,my+y*ms) for x,y in source]
        end=[(cx+x*cs,cy+y*cs) for x,y in (score_point(*point) for point in target)]
        pairs.append((resample(start),resample(end)))
    return tuple(pairs)


def rehearsal_bridge(g,t):
    mark=1-anim(t,BRIDGE_START,BRIDGE_START+.13)
    visible=anim(t,INTRO_LENGTH-.29,INTRO_LENGTH)
    if visible:
        with g.opacity(visible):
            ensemble(g,0.,False,conductor=False)
    if mark:
        with g.move(*OPENING_MARK):
            g.c.set_source_surface(mark_surface(),0,0)
            g.c.paint_with_alpha(mark)
    conductor=anim(t,INTRO_LENGTH-.12,INTRO_LENGTH)
    if conductor:
        with g.opacity(conductor):
            singer(g,*CONDUCTOR,0,0,0.,0.)
    progress=anim(t,BRIDGE_START+.075,INTRO_LENGTH-.105)
    ink=(1-mark)*(1-conductor)
    for i,(start,end) in enumerate(opening_book_paths()):
        points=[(blend(x1,x2,progress),blend(y1,y2,progress))
                for (x1,y1),(x2,y2) in zip(start,end)]
        g.line(points,INK,blend(1.35,3.3 if i<2 else 1.9,progress),ink)


def frame(t,width=1920,height=1080):
    canvas=cairo.ImageSurface(cairo.FORMAT_RGB24,width,height)
    context=cairo.Context(canvas)
    context.set_source_surface(paper_surface(width,height));context.paint()
    context.set_antialias(cairo.ANTIALIAS_BEST)
    context.scale(width/W,height/H)
    g=Brush(context)
    t-=INTRO_LENGTH
    if t<0.:
        opening=t+INTRO_LENGTH
        if opening<BRIDGE_START:
            title_card(g,opening)
        else:
            rehearsal_bridge(g,opening)
    elif t<PLAY_CUT[0]:
        ensemble(g,t)
    elif t<PLAY_CUT[1]:
        travel(g,t,PLAY_CUT,lambda:ensemble(g,t),lambda:playback(g,t))
    elif t<PRACTICE_CUT[0]:
        playback(g,t)
    elif t<PRACTICE_CUT[1]:
        travel(g,t,PRACTICE_CUT,lambda:playback(g,t),lambda:practice(g,t))
    elif t<TOOLS_CUT[0]:
        practice(g,t)
    elif t<TOOLS_CUT[1]:
        travel(g,t,TOOLS_CUT,lambda:practice(g,t),lambda:tools_stage(g,t))
    elif t<WIDE_CUT[0]:
        tools_stage(g,t)
    else:
        closing(g,t)
    canvas.flush()
    return Image.frombuffer('RGB',(width,height),canvas.get_data(),'raw','BGRX',canvas.get_stride(),1)


def sound(path):
    n=round(DURATION*RATE)
    bed=np.zeros((n,2),dtype=np.float64)
    demo=np.zeros_like(bed)
    dry=np.zeros_like(bed)
    rng=np.random.default_rng(772)

    def write(target,at,tone,level,pan=0.):
        offset=round((at+INTRO_LENGTH)*RATE)
        section=target[offset:offset+len(tone)]
        section+=tone[:len(section),None]*level*np.sqrt((.5-pan*.5,.5+pan*.5))

    def time(seconds): return np.arange(round(seconds*RATE))/RATE

    def piano(at,midi,length,weight,pan=0.,voice='felt',track=None):
        x=time(length)
        freq=440*2**((midi-69)/12.)
        phase=2*pi*freq*x
        if voice=='mouth':
            phase+=.070*np.sin(2*pi*5.3*x)
            bend=(1.,2.,3.,4.)
            levels=(.92,.31,.095,.045)
            a,d,r=.041,.58,.056
        elif voice=='bell':
            bend=(1.,2.004,3.012,4.071)
            levels=(1.,.24,.11,.045)
            a,d,r=.003,3.92,.073
        elif voice=='air':
            phase+=.08*np.sin(2*pi*.63*x)
            bend=(1.,1.002,2.,3.006)
            levels=(.70,.22,.14,.033)
            a,d,r=.65,.14,.47
        else:
            bend=(1.,2.001,3.014,4.036)
            levels=(1.,.23,.10,.052)
            a,d,r=.012,2.7,.071
        env=(1-np.exp(-3*x/a))*np.exp(-d*x)*np.minimum(1,(length-x)/r)
        tone=sum(w*np.sin(q*phase+.19*i) for i,(w,q) in enumerate(zip(levels,bend)))*env
        write(bed if track is None else track,at,tone,weight,pan)

    # The three opening notes are the first three notes of the rehearsal melody.
    for at,pitch,weight in zip(TITLE_BEATS,THEME,cfg.TITLE_LEVELS):
        piano(at-INTRO_LENGTH,pitch,1.28,weight)
    for i,pitch in enumerate(cfg.INTRO_CHIME):
        piano(LOGO_BEAT-INTRO_LENGTH+.029*i,pitch,1.85,cfg.INTRO_CHIME_LEVELS[i],
              (i-1)*.17,'bell')
    for i,pitch in enumerate(cfg.BRIDGE_CHORD):
        piano(-.28+.054*i,pitch,1.54,cfg.BRIDGE_LEVELS[i],(i-1)*.23,'mouth')

    # Keep the harmony moving under the shots, leaving space for the app demos.
    pulse=TITLE_BEATS[1]-TITLE_BEATS[0]
    for bar,chord in enumerate(cfg.BED_CHORDS):
        at=.17+4*pulse*bar-INTRO_LENGTH
        for i,pitch in enumerate(chord):
            piano(at+.047*i,pitch,2.75,cfg.BED_CHORD_LEVELS[i],(i-1)*.29,'air')
    for start,octave in cfg.MOTIF_REPRISES:
        for i,pitch in enumerate(THEME[:3]):
            piano(start+i*pulse-INTRO_LENGTH,pitch+octave,1.23,cfg.MOTIF_LEVELS[i],(i-1)*.18)
    for (start,end,receive),side,tones,weight in cfg.RECEIVE_CHIMES:
        x=time(end-start)
        grain=np.diff(rng.normal(0,1,len(x)+1))
        write(dry,start,grain*np.sin(pi*x/(end-start))**2*(.65+.35*np.sin(x*27.)**2),cfg.SHARED_PEN_LEVEL,side)
        for i,p in enumerate(tones):
            piano(receive+.026*i,p,1.07,weight,side+(i-1)*.12,'bell')
    for (start,end),side in ((STAR_TIME,-.38),(BOLT_TIME,.38)):
        x=time(end-start)
        grain=np.diff(rng.normal(0,1,len(x)+1))
        texture=np.sin(pi*x/(end-start))**2*(.51+.49*np.sin(x*38.)**2)
        write(dry,start,grain*texture,cfg.PRIVATE_PEN_LEVEL,side)
    smooth=np.hanning(17)
    smooth/=smooth.sum()
    for (start,end),gain in cfg.CAMERA_RUSTLES:
        x=time(end-start)
        rustle=np.convolve(rng.normal(0,1,len(x)),smooth,mode='same')
        rustle*=np.sin(pi*x/(end-start))**3
        write(dry,start,rustle,gain)

    piano(DEGREES_ON[0]+.03,64,.50,cfg.DEGREES_CHIME_LEVEL,.12,'bell',demo)
    for i in range(8):
        beat=PLAY_FIRST+i*PLAY_STEP
        gain=blend(.60,1.,anim(beat,PLAY_FIRST,PLAY_FIRST+.48))
        for j,track in enumerate(VOICES):
            piano(beat,track[i],.34,cfg.PLAY_VOICE_LEVELS[j]*level(j,beat)*gain,
                  (-.22,-.08,.08,.22)[j],track=demo)
    write(demo,SING_FIRST,sung_phrase(),cfg.SING_INPUT_LEVEL*10**(cfg.SING_GAIN_DB/20),-.08)
    for i,midi in enumerate(cfg.KEYS_CHORD):
        piano(KEYS_PLAY,midi,.65,cfg.KEYS_LEVEL,(i-2)*.14,track=demo)
    for i in range(BEAT_COUNT):
        x=time(.107);freq=1500 if i%4==0 else 1170
        click=(np.sin(2*pi*freq*x)+.19*np.sin(2*pi*2360*x))*np.exp(-68*x)*np.minimum(1,x/.0017)
        write(dry,BEAT_FIRST+i*BEAT_STEP,click,cfg.METRONOME_LEVELS[0 if i%4==0 else 1],.29)

    x=time(.87)
    move=np.diff(rng.normal(0.,1.,len(x)+1))
    write(dry,GATHER,move*np.sin(pi*x/.87)**4,cfg.GATHER_RUSTLE_LEVEL)
    for i,note in enumerate(cfg.ENDING_CHORD):
        piano(ICON_IN+.041*i,note,2.22,cfg.ENDING_LEVELS[i],(i-2)*.14,'bell')
    piano(QR_IN[0]+.19,67,1.03,cfg.QR_CHIME_LEVEL,.18,'bell')
    clock=np.arange(n)/RATE-INTRO_LENGTH
    down=np.clip((clock-(PLAY_FIRST-.13))/.55,0,1)
    up=np.clip((clock-(TOOLS_CUT[0]-.22))/.77,0,1)
    duck=1-cfg.BED_DUCK_DEPTH*down*down*(3-2*down)*(1-up*up*(3-2*up))
    bed*=cfg.BED_MIX_LEVEL*duck[:,None]
    demo*=cfg.DEMO_MIX_LEVEL
    music=bed+demo
    room=music.copy()
    for lag,weight,swap in ((.049,.078,True),(.089,.050,False),(.141,.031,True),(.219,.019,False)):
        n=round(lag*RATE)
        room[n:]+=weight*(music[:-n,::-1] if swap else music[:-n])
    complete=dry+room
    fade=round(cfg.MASTER_FADE*RATE)
    complete[-fade:]*=np.linspace(1,0,fade)[:,None]
    complete*=min(cfg.MASTER_GAIN_LIMIT,cfg.MASTER_PEAK_LIMIT/max(.001,np.max(np.abs(complete))))
    with wave.open(str(path),'wb') as wav:
        wav.setparams((2,2,RATE,0,'NONE','not compressed'))
        wav.writeframes((32767*complete).astype('<i2').tobytes())


def render(file,width,height,cover=None,draw_frame=frame):
    temp_video=file.with_suffix('.part.mp4')
    with tempfile.TemporaryDirectory() as tmp:
        mix_path=Path(tmp)/'mix.wav'
        cover_path=Path(tmp)/'cover.jpg'
        sound(mix_path)
        draw_frame(COVER_TIME,width,height).save(cover_path,quality=96,subsampling=0)
        cmd=['ffmpeg','-hide_banner','-v','error','-y','-f','rawvideo','-pixel_format','rgb24',
             '-video_size',f'{width}x{height}','-framerate',str(FPS),'-i','pipe:0',
             '-i',str(mix_path),'-i',str(cover_path),'-map','0:v:0','-map','1:a:0','-map','2:v:0',
             '-filter:v:0','scale=out_color_matrix=bt709','-c:v:0','libx264','-preset:v:0','fast',
             '-crf:v:0','17','-threads:v:0','3','-filter_threads','1','-pix_fmt:v:0','yuv420p',
             '-color_range:v:0','tv','-colorspace:v:0','bt709','-color_primaries:v:0','bt709',
             '-color_trc:v:0','bt709','-c:a','aac','-b:a','160k',
             '-c:v:1','copy','-disposition:v:1','attached_pic','-movflags','+faststart',str(temp_video)]
        with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
            try:
                for i in range(FRAMES):
                    proc.stdin.write(draw_frame(i/FPS,width,height).tobytes())
                    if i%90==89:print(f'{i+1}/{FRAMES}',flush=True)
            finally:
                proc.stdin.close()
            if proc.wait()!=0:
                raise RuntimeError('FFmpeg encoding failed.')
        temp_video.replace(file)
        if cover is not None:
            cover.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(cover_path,cover)
    print(file,file.stat().st_size,flush=True)


def main(draw_frame=frame,resolution=cfg.LANDSCAPE_SIZE):
    parser=ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--stills',type=float,nargs='+')
    parser.add_argument('--scale',type=float,default=1.)
    parser.add_argument('--cover',type=Path,help='Also export the embedded cover as a JPEG.')
    args=parser.parse_args()
    if args.cover and (args.stills or args.cover.resolve()==args.output.resolve()):
        parser.error('--cover takes a separate JPEG path when rendering a video.')
    w,h=(round(x*args.scale/2)*2 for x in resolution)
    if args.stills:
        args.output.mkdir(parents=True,exist_ok=True)
        for t in args.stills:
            draw_frame(t,w,h).save(args.output/f'{t:05.2f}.jpg',quality=96,subsampling=0)
    else:
        args.output.parent.mkdir(parents=True,exist_ok=True)
        render(args.output,w,h,args.cover,draw_frame)


if __name__=='__main__':
    main()
