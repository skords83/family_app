"""No Docker, network, or app startup. Synthetic OCI and Trivy records only."""
import io,json,tarfile,tempfile,datetime as dt,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from verify import digest,verify
from gate import fresh,gate
def rejected(label,fn):
    try:fn()
    except ValueError as e:print('PASS reject',label,e);return
    raise AssertionError(label)
with tempfile.TemporaryDirectory() as tmp:
    p=Path(tmp)
    rev='a'*40
    files={'oci-layout':b'{"imageLayoutVersion":"1.0.0"}'}
    def desc(o):
        data=json.dumps(o).encode()
        h=digest(data)
        files['blobs/sha256/'+h[7:]]=data
        return dict(digest=h,size=len(data))
    cfg=dict(os='linux',architecture='amd64',config=dict(User='1000:1000',WorkingDir='/app/backend',Cmd=['/usr/local/bin/node','dist/index.js'],Labels={'org.opencontainers.image.revision':rev}))
    image=desc(dict(schemaVersion=2,config=desc(cfg),layers=[dict(**desc({}),mediaType='application/vnd.oci.image.layer.v1.tar+gzip')]))
    layers=[dict(**desc(dict(predicateType=t,predicate={'fixture':True},subject=[{'name':'pkg:docker/test','digest':{'sha256':image['digest'][7:]}}])),mediaType='application/vnd.in-toto+json') for t in ('https://slsa.dev/provenance/v1','https://spdx.dev/Document')]
    a=desc(dict(schemaVersion=2,config=desc({}),layers=layers))
    a.update(platform=dict(os='unknown',architecture='unknown'),annotations={'vnd.docker.reference.type':'attestation-manifest','vnd.docker.reference.digest':image['digest']})
    def build():
        idx=desc(dict(schemaVersion=2,manifests=[image,a]))
        files['index.json']=json.dumps(dict(schemaVersion=2,manifests=[idx])).encode()
        (p/'meta').write_text(json.dumps({'containerimage.digest':idx['digest']}))
        with tarfile.open(p/'mock.tar','w') as t:
            for n,b in files.items():
                m=tarfile.TarInfo(n);m.size=len(b);t.addfile(m,io.BytesIO(b))
    def run(name,r=rev):return verify(p/'mock.tar',p/'meta',p/name,r,'backend')
    build();run('single');print('PASS nested OCI + two attestations')
    good=a.copy()
    missing=dict(predicateType='https://spdx.dev/Document',predicate={'fixture':True},subject=[])
    bad=desc(dict(schemaVersion=2,config=desc({}),layers=[layers[0],dict(**desc(missing),mediaType='application/vnd.in-toto+json')]))
    a.update(bad)
    build();rejected('empty subject',lambda:run('empty-subject'))
    if not verify(p/'mock.tar',p/'meta',p/'diagnostic',rev,'backend','scan-only')['blockers']:
        raise AssertionError('missing blocker')
    a.update(good);build()
    rejected('revision',lambda:run('wrong','b'*40))
    a['annotations']['vnd.docker.reference.digest']='sha256:'+'b'*64
    build();rejected('attestation',lambda:run('ref'))
    files['blobs/sha256/'+image['digest'][7:]]=b'broken'
    build();rejected('blob',lambda:run('corrupt'))
    def clock(days):
        (p/'db').write_text(json.dumps({'UpdatedAt':(dt.datetime.now(dt.timezone.utc)-dt.timedelta(days=days)).isoformat()}))
        fresh(p/'db')
    clock(0);rejected('age',lambda:clock(2))
    def report(role,pkgs,issues=None,ident='x'):
        (p/(role+'-identity.json')).write_text(json.dumps(dict(config='x')))
        (p/(role+'.json')).write_text(json.dumps(dict(Metadata=dict(ImageID=ident),Results=[dict(Packages=[dict(Name=n,Version=v) for n,v in pkgs.items()],Vulnerabilities=issues)])))
    b=dict(busybox='1.38.0-r13',ssl_client='1.38.0-r13',musl='1.2.6-r7')
    b['busybox-binsh']=b['busybox']
    app={'express':'4.22.3','body-parser':'1.20.9','proxy-addr':'2.0.8','zod':'4.6.7'}
    report('builder',dict(b,typescript='5.9.3',express='4.22.3'))
    report('base',b);report('backend',app);gate(p);print('PASS complete reports')
    for label,pkgs,issues,identity in [('identity',app,None,'y'),('empty',{},None,'x'),('glob',dict(app,glob='7.2.3'),None,'x'),('high',app,[dict(Severity='HIGH',VulnerabilityID='TEST',PkgName='test',InstalledVersion='0')],'x')]:
        report('backend',pkgs,issues,identity);rejected(label,lambda:gate(p))
    report('backend',app);report('base',dict(b,busybox='1.38.0-r9'));rejected('old busybox',lambda:gate(p))

    report('base',b)
    report('builder',dict(b,typescript='5.9.3',express='4.22.3',tar='7.5.22'))
    rejected('tar in compiler',lambda:gate(p))
