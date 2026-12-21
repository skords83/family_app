import datetime as dt,json,sys
from pathlib import Path
def require(ok,msg):
    if not ok:raise ValueError(msg)
def fresh(path):
    stamp=json.loads(Path(path).read_text())['UpdatedAt']
    age=dt.datetime.now(dt.timezone.utc)-dt.datetime.fromisoformat(stamp.replace('Z','+00:00'))
    require(-600<=age.total_seconds()<=86400,'Trivy database not current')
    print('Trivy DB UTC',stamp)
def gate(root):
    root=Path(root)
    issues=[]; blockers=[]
    for role in ['base','builder','backend']:
        doc=json.loads((root/(role+'.json')).read_text())
        verified=json.loads((root/(role+'-identity.json')).read_text())
        blockers.extend(verified.get('blockers',[]))
        require(doc['Metadata']['ImageID']==verified['config'],'scan identity '+role)
        packages={(p['Name'],p['Version']) for r in doc['Results'] for p in (r.get('Packages') or [])}
        require(not any(n in {'npm','glob','minimatch','tar','yarn'} for n,v in packages),'unexpected package manager or CLI dependencies in '+role)
        if role=='builder':
            require(('typescript','5.9.3') in packages and ('express','4.22.3') in packages,'compiler inventory incomplete')
        if role!='backend':
            for n in ('busybox','busybox-binsh','ssl_client'):require((n,'1.38.0-r13') in packages,n+' missing/unpatched')
            require(('musl','1.2.6-r7') in packages,'musl evidence missing')
        else:
            for n,v in [('express','4.22.3'),('proxy-addr','2.0.8'),('body-parser','1.20.9'),('zod','4.6.7')]:
                require((n,v) in packages,'incomplete backend analysis '+n)
            require(not any(n in {'busybox','npm','glob','ts-node-dev','tar','yarn'} for n,v in packages),'unexpected tools')
        for r in doc['Results']:
            for v in r.get('Vulnerabilities') or []:
                issues.append([role,v['Severity'],v['VulnerabilityID'],v['PkgName'],v['InstalledVersion'],v.get('FixedVersion',''),v.get('PkgPath','')])
        print(role,len(packages),'unique package versions')
    (root/'findings.json').write_text(json.dumps(issues,indent=2))
    print(len(issues),'findings incl. build tools. No deployment approval.')
    if any(i[1] not in ('MEDIUM','LOW','NEGLIGIBLE') for i in issues):
        blockers.append('critical/high/unknown or invalid severity')
    result={'status':'BLOCKED' if blockers else ('REVIEW' if issues else 'CHECKS PASSED'),
            'production_approved':False,'blockers':blockers,'findings':len(issues)}
    (root/'summary.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result))
    require(not blockers,'BLOCKED: '+', '.join(blockers))
    if issues:print('REVIEW lower severity findings explicitly')
if __name__=='__main__':
    if sys.argv[1]=='db':fresh(sys.argv[2])
    else:
        try:gate(sys.argv[1])
        except ValueError as exc:raise SystemExit(str(exc))
