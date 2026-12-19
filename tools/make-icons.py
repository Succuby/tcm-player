"""Renders web/icons/tcm.svg to the PNG/ICO icons with headless Edge + Pillow.
Usage: python tools/make-icons.py"""
import os
import subprocess
import tempfile

from PIL import Image

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
icons = os.path.join(root, 'web', 'icons')
svg = open(os.path.join(icons, 'tcm.svg'), encoding='utf-8').read().replace('__UID__', 'i')
tmp = tempfile.mkdtemp()
html = os.path.join(tmp, 'icon.html')
open(html, 'w', encoding='utf-8').write(
    '<!doctype html><html><body style="margin:0;width:512px;height:512px;background:#0b0d0c;'
    'display:grid;place-items:center"><div style="width:440px;height:440px">'
    + svg.replace('<svg ', '<svg width="440" height="440" ') + '</div></body></html>')
png = os.path.join(tmp, 'icon.png')
edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
subprocess.run([edge, '--headless=new', '--disable-gpu', '--user-data-dir=' + os.path.join(tmp, 'profile'), '--hide-scrollbars', '--window-size=512,512',
                '--screenshot=' + png, 'file:///' + html.replace(os.sep, '/')], check=True, timeout=60)
img = Image.open(png).convert('RGBA').crop((0, 0, 512, 512))
for s in (512, 192, 180):
    img.resize((s, s), Image.LANCZOS).save(os.path.join(icons, f'icon-{s}.png'))
img.save(os.path.join(icons, 'tcm.ico'),
         sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print('icons written to', icons)
