"""Regression fixtures for the RC4 extractor. No network or Docker needed."""
import io, tarfile, tempfile, subprocess
from pathlib import Path
js = """
const fs=require('node:fs'), crypto=require('node:crypto');
const {extract}=require('./install.cjs');
const data=fs.readFileSync(0);
const integrity='sha512-'+crypto.createHash('sha512').update(data).digest('base64');
try {
  extract({key:'node_modules/fixture',version:'1',integrity},data,process.argv[1]);
  console.log('accepted');
} catch(e) {
  if(!e.message.includes('Rejected archive entry')) throw e;
  console.log('rejected');
}
"""
for name, kind, expected in [
    ('package', tarfile.DIRTYPE, 'accepted'),
    ('package/', tarfile.DIRTYPE, 'accepted'),
    ('package', tarfile.REGTYPE, 'rejected'),
    ('package/other', tarfile.SYMTYPE, 'rejected'),
    ('package/other', tarfile.LNKTYPE, 'rejected'),
    ('other/file', tarfile.REGTYPE, 'rejected'),
    ('package//file', tarfile.REGTYPE, 'rejected'),
]:
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w:gz') as archive:
        manifest = b'{"name":"fixture","version":"1"}'
        item = tarfile.TarInfo('package/package.json')
        item.size = len(manifest)
        archive.addfile(item, io.BytesIO(manifest))
        item = tarfile.TarInfo(name)
        item.type = kind
        item.mode = 0o755
        if item.issym() or item.islnk():
            item.linkname = 'package/package.json'
        if name=='package' and item.isdir():
            item.name = 'package'
            item.type = tarfile.REGTYPE
            header = bytearray(item.tobuf())
            header[156:157] = tarfile.DIRTYPE
            header[148:156] = b' '*8
            header[148:156] = ('%06o'%sum(header)).encode()+bytes([0,32])
            archive.fileobj.write(header)
            archive.offset += 512
        else:
            archive.addfile(item)
    with tempfile.TemporaryDirectory() as tmp:
        result = subprocess.check_output(['node','-e',js,tmp+'/out'],
            cwd=Path(__file__).resolve().parent,input=data.getvalue())
        if result.decode().strip()!=expected:
            raise RuntimeError((name,kind,result))
print('PASS 7 archive cases')
