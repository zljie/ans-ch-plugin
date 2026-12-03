from pathlib import Path
from hashlib import sha256
import json, os, sys

out = Path(__file__).resolve().parent
data = Path.home()/'.codexhost'
plugin = data/'host-extensions/ans-sprint'
extdata = data/'host-extension-data/ans-sprint'
read = lambda f: json.loads(f.read_text())
project = Path(read(extdata/'settings.json')['values']['projectDir'])
assert project == Path(os.environ['ANS_TEST_PROJECT'])
iteration = read(project/'wiki/iterations/ITER-2.json')
active = read(plugin/'active.json')
root = plugin/active['generation']
state = read(data/'shared-host-ready.json')
team = iteration['team']
roles = {m['role']: iteration['jobs'][m['key']] for m in team['members']}
job = iteration['jobs'].get(team.get('director'), {})
contracts = {str(f.relative_to(project)):sha256(f.read_bytes()).hexdigest() for sub in ('raw/goals','wiki/workitems') for f in (project/sub).rglob('*.md')}
summary = {'version':read(root/'manifest.json')['version'],'iteration':iteration['number'],'goal':team['packet']['goalKey'],'revision':team['revision'],'teamId':team['id'],'phase':team['phase'],'hostPid':state.get('pid'),'members':{k:v['thread'] for k,v in roles.items()},'reports':sum(bool(j.get('report')) for j in roles.values()),'directorStatus':job.get('status'),'directorThread':job.get('thread'),'optionTitles':[a['title'] for a in (team.get('result') or {}).get('options',[])],'contractHashes':contracts,'laneHashes':{k:sha256(json.dumps(v,sort_keys=True,ensure_ascii=False).encode()).hexdigest() for k,v in iteration.get('lanes',{}).items()},'selected':team.get('selected')}
assert len(roles) == 6 and summary['goal']=='GOAL-002' and summary['iteration']==2
if sys.argv[-1]=='before':
 assert summary['version']=='1.5.1' and team['phase']=='analysis' and len(set(summary['members'].values()))==6
 (out/'before.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n')
 print('Before:',summary['version'],team['phase'],summary['reports'],'reports',len(contracts),'canonical files',len(summary['laneHashes']),'goal lane')
else:
 before=read(out/'before.json')
 for k in ('members','goal','revision','iteration','teamId','hostPid','laneHashes','contractHashes','selected'):assert before[k]==summary[k],k
 assert type(summary['hostPid'])==int and summary['version']=='1.5.2'
 assert summary['phase']=='choice' and summary['reports']==6 and summary['directorStatus']=='done' and len(summary['optionTitles'])==3
 assert all(j['status']=='done' for j in roles.values()) and sum(j['kind']=='synthesis' and j.get('title','').startswith('方案 2') for j in iteration['jobs'].values())==1
 (out/'after.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n')
 print('After:',summary['version'],summary['phase'],summary['reports'],'original threads',len(summary['optionTitles']),'options',len(contracts),'canonical file hashes identical, existing lane and Host PID identical.')
