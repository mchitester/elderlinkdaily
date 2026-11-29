import re
r=open('src/rkrules.js').read().replace('export ','')
p=open('rk_page.html').read().replace('/*RULES*/',r)
import os;os.makedirs('public/rummikub',exist_ok=True);open('public/rummikub/index.html','w').write(p)
