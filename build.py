from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
import hashlib,json
root=Path(__file__).resolve().parent
out=root/'dist'
out.mkdir(exist_ok=True)
ext=root/'extension'
version=json.loads((ext/'manifest.json').read_text())['version']
extfiles='manifest.json background.js content.js options.html options.css options.js privacy.html privacy.css icon.svg _locales/en/messages.json _locales/zh_CN/messages.json'.split()
public=[ext/f for f in extfiles]
sources=public+[root/f for f in 'build.py README.md install.sh uninstall.sh docs/AMO.md docs/setup-en.png docs/setup-zh.png'.split()]
sources += [root/'companion'/f for f in 'package.json package-lock.json agent.mjs bridge.mjs persistent-store.mjs ref-files.mjs review.mjs server.mjs upload-validation.mjs visual_qa.py'.split()]
sources += sorted((root/'tests').glob('test-*.mjs'))
hashes=[]
for kind,files in [('firefox',public),('source',sources)]:
 name='relay-gemini-'+kind+'-'+version
 archive=out/(name+'.zip')
 with ZipFile(archive,'w',ZIP_DEFLATED) as z:
  for f in files:
   assert f.is_file() and not f.is_symlink(),f
   assert str(Path.home()).encode() not in f.read_bytes(),f
   dest=f.relative_to(ext) if kind=='firefox' else Path(name)/f.relative_to(root)
   z.write(f,dest)
 with ZipFile(archive) as z:
  assert z.testzip() is None and len(z.namelist())==len(files)
 print(archive.name,len(files),archive.stat().st_size)
 hashes.append(hashlib.sha256(archive.read_bytes()).hexdigest()+'  '+archive.name)
(out/'SHA256SUMS').write_text('\n'.join(hashes)+'\n')
