#!/usr/bin/env python3
"""extract-icon.py <icons.html> <symbol-id> > icon-source.svg

Turns one <symbol> from an icon-family mockup page (e.g. plan/visual/
bgb-app-icons-agy.html, symbol "icon-bgb-a") into the standalone, full-bleed
180x180 icon-source.svg that render-icons.mjs consumes. Every gradient/filter
the symbol references via url(#id) is copied along with it.
Standard library only; run with `python3 -I`.
"""
import re
import sys


def element(html, tag, el_id):
    m = re.search(r'<%s\b[^>]*\bid="%s"[^>]*>.*?</%s>' % (tag, re.escape(el_id), tag), html, re.S)
    return m.group(0) if m else None


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    html = open(sys.argv[1], encoding='utf-8').read()
    sym = element(html, 'symbol', sys.argv[2])
    if not sym:
        sys.exit('symbol not found: %s' % sys.argv[2])
    inner = re.sub(r'^<symbol\b[^>]*>|</symbol>$', '', sym.strip(), flags=re.S)
    vb = re.search(r'viewBox="([^"]+)"', sym)
    defs = []
    for ref in sorted(set(re.findall(r'url\(#([\w-]+)\)', inner))):
        for tag in ('linearGradient', 'radialGradient', 'filter', 'clipPath', 'mask', 'pattern'):
            el = element(html, tag, ref)
            if el:
                defs.append(el)
                break
        else:
            sys.exit('referenced def not found: #%s' % ref)
    if re.search(r'<use\b', inner):
        sys.exit('symbol uses <use>; extract the symbol it points at instead')
    sys.stdout.write(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s" width="180" height="180">\n'
        '  <!-- extracted from %s#%s by templates/pwa/extract-icon.py -->\n'
        '  <defs>%s</defs>\n%s\n</svg>\n'
        % (vb.group(1) if vb else '0 0 180 180', sys.argv[1].split('/')[-1], sys.argv[2], '\n'.join(defs), inner.strip())
    )


if __name__ == '__main__':
    main()
