# Genera roncar.html: toda la app en un solo archivo (sin service worker ni manifest).
import json, re, base64, sys
def leer(f): return open(f, encoding='utf-8').read()
js = ''
for f in ['detector.js', 'sonido.js', 'app.js']:
    s = leer(f)
    s = re.sub(r"^import .*?;\n", '', s, flags=re.M)
    s = re.sub(r"^export ", '', s, flags=re.M)
    js += f'\n// ---- {f} ----\n' + s
html = leer('index.html')
html = html.replace('<link rel="manifest" href="manifest.webmanifest">\n', '')
icon = base64.b64encode(open('icon.svg','rb').read()).decode()
html = html.replace('href="icon.svg"', f'href="data:image/svg+xml;base64,{icon}"')
html = re.sub(r'<link rel="apple-touch-icon"[^>]*>\n', '', html)
worklet = 'window.WORKLET_SRC = ' + json.dumps(leer('worklet.js')) + ';'
html = html.replace('<script type="module" src="app.js"></script>',
    '<script>' + worklet + '</script>\n<script type="module">{' + js.replace('</script', '<\\/script') + '\n}</script>')
open(sys.argv[1], 'w', encoding='utf-8').write(html)
