#!/usr/bin/env python3
"""Генерация иконок. python3 tools/make_icon.py main|admin <res_dir>
Рисуем вешалку в системе координат 108x108 (как adaptive-icon), safe-zone = круг d=66 в центре."""
import sys, math, pathlib
from PIL import Image, ImageDraw

THEMES = {
 'main':  dict(bg=(7,91,70),   glow=(12,112,87), fg=(250,246,228), accent=(255,196,70)),
 'admin': dict(bg=(24,36,84),  glow=(38,54,115), fg=(250,246,228), accent=(255,196,70)),
}
# геометрия вешалки (viewport 108)
HOOK_C=(54,40); HOOK_R=6; NECK=(54,52); L=(30,72); R=(78,72); W=5.0

def draw_hanger(d, k, ox, oy, col, accent, w=W):
    X=lambda p:(ox+p[0]*k, oy+p[1]*k)
    def line(a,b):
        d.line([X(a),X(b)], fill=col, width=round(w*k))
        for p in (a,b):
            x,y=X(p); r=w*k/2; d.ellipse([x-r,y-r,x+r,y+r], fill=col)
    # шея + крюк: полилиния по окружности от низа (90°) через право и верх до левой точки (-180°)
    pts=[NECK,(54,46)]
    for i in range(0,61):
        th=math.radians(90-270*i/60); pts.append((HOOK_C[0]+HOOK_R*math.cos(th), HOOK_C[1]+HOOK_R*math.sin(th)))
    for a_,b_ in zip(pts,pts[1:]): line(a_,b_)
    # плечи
    line(NECK,L); line(NECK,R); line(L,R)
    # акцент: «ценник»-точка на нижней перекладине
    ax,ay=X((54,72)); ar=3.2*k; d.ellipse([ax-ar,ay-ar,ax+ar,ay+ar], fill=accent)

def render(theme, size, shape):
    S=4; N=size*S; t=THEMES[theme]
    im=Image.new('RGBA',(N,N),(0,0,0,0)); d=ImageDraw.Draw(im)
    if shape=='fg':      # прозрачный слой для adaptive (без фона)
        k=N/108; draw_hanger(d,k,0,0,t['fg'],t['accent'])
    else:
        # фон: радиальный градиент
        bg=Image.new('RGBA',(N,N),t['bg']+(255,)); g=Image.new('L',(N,N),0); gd=ImageDraw.Draw(g)
        for i in range(60,0,-1):
            r=N*0.62*i/60; gd.ellipse([N*0.5-r,N*0.42-r,N*0.5+r,N*0.42+r], fill=int(255*(1-i/60)**1.2*0.9))
        glow=Image.new('RGBA',(N,N),t['glow']+(255,)); bg=Image.composite(glow,bg,g)
        mask=Image.new('L',(N,N),0); md=ImageDraw.Draw(mask)
        if shape=='round': md.ellipse([0,0,N-1,N-1],fill=255)
        else: md.rounded_rectangle([0,0,N-1,N-1],radius=int(N*0.22),fill=255)
        im.paste(bg,(0,0),mask)
        k=N/108*1.18; off=(N-108*k)/2   # у legacy-иконки нет маски -> можно крупнее
        draw_hanger(d,k,off,off+N*0.005,t['fg'],t['accent'])
        # d рисовал поверх im до вставки? — рисуем на копии с маской
        im2=Image.new('RGBA',(N,N),(0,0,0,0)); im2.paste(im,(0,0),mask) ; im=im2
    return im.resize((size,size),Image.LANCZOS)

if __name__=='__main__':
    theme=sys.argv[1]; res=pathlib.Path(sys.argv[2])
    for dens,px in dict(mdpi=48,hdpi=72,xhdpi=96,xxhdpi=144,xxxhdpi=192).items():
        p=res/('mipmap-'+dens); p.mkdir(parents=True,exist_ok=True)
        render(theme,px,'square').save(p/'ic_launcher.png'); render(theme,px,'round').save(p/'ic_launcher_round.png')
    render(theme,512,'square').save(res/'icon_512.png') if False else None
    t=THEMES[theme]; hexc=lambda c:'#%02X%02X%02X'%c
    (res/'values').mkdir(exist_ok=True); (res/'values/colors.xml').write_text('<resources><color name="launcher_background">%s</color></resources>'%hexc(t['bg']))
    (res/'drawable').mkdir(exist_ok=True)
    (res/'drawable/ic_launcher_foreground.xml').write_text(f'''<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
<path android:fillColor="{hexc(t['glow'])}" android:pathData="M54,54m-30,0a30,30 0,1 0,60 0a30,30 0,1 0,-60 0"/>
<path android:strokeColor="{hexc(t['fg'])}" android:strokeWidth="{W}" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="@android:color/transparent" android:pathData="M54,52L54,46A6,6 0 1,0 48,40M54,52L30,72L78,72Z"/>
<path android:fillColor="{hexc(t['accent'])}" android:pathData="M54,72m-3.2,0a3.2,3.2 0 1 0 6.4,0a3.2,3.2 0 1 0 -6.4,0"/>
</vector>''')
    print('ok',theme)
