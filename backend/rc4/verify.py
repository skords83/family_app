"""Verify an OCI export and write just the selected image as a single-manifest OCI layout."""
import hashlib, json, os, re, sys, tarfile
from pathlib import Path
def check(ok,why):
    if not ok: raise ValueError(why)
def digest(b):return 'sha256:'+hashlib.sha256(b).hexdigest()
def verify(archive,metadata,layout,rev,kind,defer=None):
    layout=Path(layout)
    (layout/'blobs/sha256').mkdir(parents=True)
    with tarfile.open(archive,'r:') as tar:
        entries={}
        for m in tar:
            name=m.name.removeprefix('./')
            check(name not in entries and (m.isfile() or m.isdir()),'unsafe entry')
            entries[name]=m
        def read(name):return tar.extractfile(entries[name]).read()
        check(json.loads(read('oci-layout'))['imageLayoutVersion']=='1.0.0','layout')
        top=read('index.json')
        index=json.loads(top)
        roots=index['manifests']
        root=json.loads(Path(metadata).read_text())['containerimage.digest']
        check(root==digest(top) or (len(roots)==1 and root==roots[0]['digest']),'metadata mismatch')
        blobs=set()
        def blob(d,save=False):
            h=d['digest']
            check(re.fullmatch(r'sha256:[a-f0-9]{64}',h),'digest')
            name='blobs/sha256/'+h[7:]
            b=read(name)
            check(len(b)==d['size'] and digest(b)==h,'incorrect size/hash')
            blobs.add(h)
            if save:(layout/name).write_bytes(b)
            return b
        images=[]; proofs=[]; blockers=[]
        def walk(d,depth=0):
            check(depth<5,'nested index')
            raw=blob(d)
            o=json.loads(raw)
            check(o['schemaVersion']==2,'schema')
            if 'manifests' in o:
                for child in o['manifests']:walk(child,depth+1)
                return
            a=d.get('annotations',{})
            p=d.get('platform',{})
            att=a.get('vnd.docker.reference.type')=='attestation-manifest'
            c=json.loads(blob(o['config'],not att))
            check(len(o['layers'])>0,'empty layers')
            if att:
                check(p.get('architecture')==p.get('os')=='unknown' and c.get('architecture') in (None,'unknown') and c.get('os') in (None,'unknown'),'attestation platform')
                for layer in o['layers']:
                    check(layer['mediaType']=='application/vnd.in-toto+json','attestation layer')
                    stmt=json.loads(blob(layer))
                    ref=a['vnd.docker.reference.digest']
                    subjects=stmt.get('subject')
                    if subjects == [] and defer=='scan-only':
                        blockers.append('EMPTY subject: '+stmt['predicateType'])
                    else:
                        check(isinstance(subjects,list) and bool(subjects) and all(
                        s.get('name') and s.get('digest',{}).get('sha256')==ref[7:]
                        for s in subjects),'subject mismatch')
                    check(isinstance(stmt.get('predicate'),dict) and bool(stmt['predicate']),'empty predicate')
                    proofs.append((ref,stmt['predicateType']))
                return
            check(c['os']=='linux' and c['architecture']=='amd64' and p.get('os','linux')=='linux' and p.get('architecture','amd64')=='amd64','platform')
            if kind=='backend':
                cfg=c['config']
                check(cfg['Labels']['org.opencontainers.image.revision']==rev,'revision')
                check(cfg['User']=='1000:1000' and cfg['WorkingDir']=='/app/backend','user or cwd')
                check(not cfg.get('Entrypoint') and cfg['Cmd']==['/usr/local/bin/node','dist/index.js'],'command')
                check(not any(k.startswith(('HEATING_', 'FAMILY_', 'DATABASE_URL=', 'JWT_SECRET=')) for k in cfg.get('Env',[])),'embedded config')
            blob(d,True)
            for layer in o['layers']:
                check(layer['mediaType']=='application/vnd.oci.image.layer.v1.tar+gzip','expected gzip')
                blob(layer,True)
            images.append((d,o['config']['digest']))
        for desc in roots:walk(desc)
        check(len(images)==1,'expected one executable image')
        desc,config=images[0]
        check(all(ref==desc['digest'] for ref,_ in proofs),'wrong attestation')
        if kind=='backend':
            for prefix in ('https://slsa.dev/provenance/', 'https://spdx.dev/Document'):
                if not any(v.startswith(prefix) for _,v in proofs):
                    check(defer=='scan-only','missing '+prefix)
                    blockers.append('missing '+prefix)
        (layout/'oci-layout').write_bytes(read('oci-layout'))
        (layout/'index.json').write_text(json.dumps({'schemaVersion':2,'mediaType':'application/vnd.oci.image.index.v1+json','manifests':[desc]}))
        return dict(blockers=blockers,role=kind,revision=rev if kind=='backend' else None,root=root,manifest=desc['digest'],config=config,proofs=proofs,verified_blobs=len(blobs))
if __name__=='__main__':print(json.dumps(verify(*sys.argv[1:]),indent=2))
