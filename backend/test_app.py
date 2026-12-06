import json
import tempfile
import time
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
from backend.app import create_app, JobInput, plan_for

TOKEN='local-test-bearer-token'
HEADERS={'Authorization':'Bearer '+TOKEN}
class EventsTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.path=str(Path(self.temp.name)/'events.sqlite')
    def tearDown(self):self.temp.cleanup()
    def make(self):return create_app(self.path,[TOKEN,'another-local-token'],.001)
    def wait(self,client,id):
        for _ in range(500):
            r=client.get('/api/v1/analyses/'+id,headers=HEADERS).json()
            if r['status']!='running':return r
            time.sleep(.003)
        self.fail('Job did not terminate')
    def events(self,client,id,after=0):
        r=client.get('/api/v1/analyses/'+id+'/events',headers={**HEADERS,'Last-Event-ID':str(after)})
        self.assertEqual(r.status_code,200)
        self.assertIn('text/event-stream',r.headers['content-type'])
        return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith('data: ')]
    def test_supplied_fixture_contract(self):
        plan=plan_for(JobInput(bridgeId='SB-0002',length=90,structure='concrete'))
        source=json.loads((Path(__file__).resolve().parent.parent/'data/synthetic/modeling_events.json').read_text())
        self.assertEqual(len(plan),66)
        self.assertEqual([e['original'] for e in plan],source['events'])
        self.assertEqual([e['t_ms'] for e in plan],[e['t_ms'] for e in source['events']])
        self.assertEqual(plan[-1]['t_ms'],30900)
        self.assertEqual(plan[-1]['payload']['status'],'done')
        with TestClient(self.make()) as c:
            self.assertEqual(c.post('/api/v1/analyses',json={'bridgeId':'SB-0002','length':151,'structure':'arch'},headers=HEADERS).status_code,422)
            r=c.post('/api/v1/analyses',json={'bridgeId':'SB-0002','length':90,'structure':'concrete'},headers=HEADERS)
            self.assertEqual(r.status_code,202)
            id=r.json()['id']
            # Clock-independent scheduling check: no geometry is emitted at t=0.
            time.sleep(.02)
            self.assertEqual(c.get('/api/v1/analyses/'+id,headers=HEADERS).json()['sequence'],0)
            c.post('/api/v1/analyses/'+id+'/cancel',headers=HEADERS)
    def test_complete_replay_auth_resume(self):
        with TestClient(self.make()) as c:
            self.assertIn(c.post('/api/v1/analyses',json={}).status_code,[401,403])
            r=c.post('/api/v1/analyses',json={'bridgeId':'SB-0001'},headers=HEADERS)
            self.assertEqual(r.status_code,202);id=r.json()['id']
            self.assertEqual(self.wait(c,id)['status'],'done')
            events=self.events(c,id);self.assertEqual([e['sequence'] for e in events],list(range(1,len(events)+1)))
            self.assertEqual(self.events(c,id,10),events[10:])
            self.assertEqual(self.events(c,id,len(events)),[])
            self.assertEqual(c.get('/api/v1/analyses/'+id+'/events',headers={**HEADERS,'Last-Event-ID':'99999'}).status_code,409)
            self.assertEqual(c.get('/api/v1/analyses/'+id+'/events',headers={**HEADERS,'Last-Event-ID':'bad'}).status_code,422)
            self.assertEqual(c.get('/api/v1/analyses/'+id,headers={'Authorization':'Bearer another-local-token'}).status_code,404)
            self.assertEqual(events[-1]['payload']['status'],'done')
        with TestClient(self.make()) as c:self.assertEqual(self.events(c,id),events,'SQLite replay survives restart exactly')
    def test_failure_and_cancel(self):
        with TestClient(self.make()) as c:
            id=c.post('/api/v1/analyses',json={'bridgeId':'SB-0001','failureMode':True},headers=HEADERS).json()['id']
            self.assertEqual(self.wait(c,id)['status'],'failed');events=self.events(c,id)
            self.assertFalse(any(e['type']=='result.frame' for e in events))
            id=c.post('/api/v1/analyses',json={'bridgeId':'SB-0001'},headers=HEADERS).json()['id']
            self.assertEqual(c.post('/api/v1/analyses/'+id+'/cancel',headers=HEADERS).json()['status'],'cancelled')
            events=self.events(c,id);self.assertEqual(events[-1]['payload']['status'],'cancelled')
            c.post('/api/v1/analyses/'+id+'/cancel',headers=HEADERS)
            self.assertEqual(self.events(c,id),events,'Cancel is idempotent')
            self.assertEqual(c.post('/api/v1/analyses',json={'bridgeId':'a','engine':'abaqus'},headers=HEADERS).status_code,422)
    def test_running_job_recovers(self):
        with TestClient(self.make()) as c:
            id=c.post('/api/v1/analyses',json={'bridgeId':'SB-0001'},headers=HEADERS).json()['id']
        with TestClient(self.make()) as c:
            self.assertEqual(self.wait(c,id)['status'],'done')
            events=self.events(c,id);self.assertEqual(len({e['sequence'] for e in events}),len(events))
if __name__=='__main__':unittest.main()
