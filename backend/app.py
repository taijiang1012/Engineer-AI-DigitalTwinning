"""Authenticated, durable stub-job SSE service. Run one Uvicorn worker.
The worker emits illustrative geometry/mesh/increment events, never Abaqus results.
"""
import asyncio
import hashlib
import json
import os
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, ConfigDict

STEPS = ['geometry', 'mesh', 'boundary', 'loads', 'solve', 'results']
RESULT_LABEL = 'Simulated result — not a finite-element result'

def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

class JobInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bridgeId: str = Field(min_length=1, max_length=80)
    length: float = Field(default=151, gt=10, le=1000, allow_inf_nan=False)
    structure: Literal['arch', 'girder', 'concrete', 'truss'] = 'arch'
    engine: Literal['stub'] = 'stub'
    failureMode: bool = False

def plan_for(body: JobInput):
    if body.bridgeId == 'SB-0002' and not body.failureMode:
        if body.length != 90 or body.structure != 'concrete':
            raise HTTPException(422, 'Supplied SB-0002 fixture requires length=90 and structure=concrete')
        return json.loads((Path(__file__).resolve().parent.parent/'data/synthetic/normalized_events.json').read_text())
    plan = []
    def add(step, kind, message, payload):
        plan.append(dict(step=step, type=kind, message=message, payload=payload))
    add('geometry', 'job.status', 'Stub job started', {'status': 'running'})
    length = body.length * .2
    for i in range(3):
        add('geometry', 'geometry.part', f'Deck D{i+1} registered', dict(id=f'D{i+1}', partId=f'D{i+1}', kind='box', position=[(i-1)*length/3,4.2,0], size=[length/3,.24,2.4], color='#b0bfcc'))
    for i, x in enumerate([-length/6, length/6]):
        add('geometry', 'geometry.part', f'Pier P{i+1}', dict(id=f'P{i+1}', partId=f'P{i+1}', kind='box', position=[x,1.8,0], size=[.6,3.6,.48], color='#a5b8c8'))
    for i, x in enumerate([-length/2, length/2]):
        add('geometry', 'geometry.part', f'Abutment AB{i+1}', dict(id=f'AB{i+1}', partId=f'AB{i+1}', kind='box', position=[x,2,0], size=[.8,4,2.8], color='#a5b8c8'))
    for i, z in enumerate([-.74,.74]):
        if body.structure in ('arch','truss'):
            for j in range(10):
                x1=(j/10-.5)*length*.92; x2=((j+1)/10-.5)*length*.92
                y1=.2+3.2*(1-(j/5-1)**2) if body.structure=='arch' else 4+(j%2)*1.8
                y2=.2+3.2*(1-((j+1)/5-1)**2) if body.structure=='arch' else 4+((j+1)%2)*1.8
                add('geometry','geometry.part',f'Girder G{i+1} segment {j+1}',dict(id=f'G{i+1}-{j}',partId=f'G{i+1}',kind='beam',position=[0,0,z],size=[.16,.16,.16],a=[x1,y1,0],b=[x2,y2,0],color='#a5b8c8'))
        else:
            add('geometry','geometry.part',f'Girder G{i+1}',dict(id=f'G{i+1}',partId=f'G{i+1}',kind='box',position=[0,3.7,z],size=[length*.92,.4,.2],color='#537795'))
    for i in range(24):
        x=-length/2+i*length/24; dx=length/24; positions=[]
        for j in range(6):
            z=-1.2+j*.48
            positions += [x,4.34,z,x+dx,4.34,z]
            if j<5: positions += [x,4.34,z,x,4.34,z+.48,x+dx,4.34,z,x,4.34,z+.48]
        add('mesh','mesh.chunk',f'Mesh chunk {i+1}/24',dict(id=f'mesh-{i}',partId=f'D{i//8+1}',positions=positions))
    for i in range(4):
        add('boundary','boundary.condition',f'Constraint {i+1}',dict(id=f'bc-{i}',position=[(-1 if i<2 else 1)*length/2,0,(-1 if i%2==0 else 1)*.9],axes='XYZ'))
    for i in range(5):
        add('loads','load.applied',f'Illustrative load {i+1}',dict(id=f'load-{i}',position=[(i-2)*length*.175,4.5,0],vector=[0,-1,0]))
    for i in range(1,17):
        add('solve','solver.increment',f'Stub increment {i}/16',dict(increment=i,total=16,displacementMm=round(3.2*i/16,3),residual=round(1/i**2,6)))
        if body.failureMode and i==5:
            add('solve','job.status','Injected non-convergence',dict(status='failed',reason='Injected failure at increment 5'));break
    if not body.failureMode:
        for i in range(1,5):
            add('results','result.frame',f'Simulated displacement frame {i}/4',dict(id=f'frame-{i}',values=dict(D1=.8*i/4,D2=3.2*i/4,D3=1.1*i/4),unit='mm',label=RESULT_LABEL))
        add('results','job.status','Stub job completed',dict(status='done'))
    for i, event in enumerate(plan):
        event['progress']=min(.82,i/(len(plan)+10)) if body.failureMode else i/(len(plan)-1)
    return plan

class Store:
    def __init__(self,path):
        Path(path).parent.mkdir(parents=True,exist_ok=True)
        self.db=sqlite3.connect(path,check_same_thread=False)
        self.db.row_factory=sqlite3.Row
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.executescript('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, bridgeId TEXT, createdAt TEXT, status TEXT, plan TEXT); CREATE TABLE IF NOT EXISTS events(jobId TEXT, sequence INTEGER, data TEXT, PRIMARY KEY(jobId,sequence));')
    def job(self,id,owner):
        row=self.db.execute('SELECT * FROM jobs WHERE id=? AND owner=?',(id,owner)).fetchone()
        if row is None: raise HTTPException(404,'Job not found')
        return row
    def events(self,id,after=0):
        return [json.loads(r[0]) for r in self.db.execute('SELECT data FROM events WHERE jobId=? AND sequence>? ORDER BY sequence',(id,after))]
    def emit(self,row,event):
        last=self.events(row['id']); sequence=len(last)+1
        event={**event,'jobId':row['id'],'sequence':sequence,'timestamp':max(now(),last[-1]['timestamp'] if last else row['createdAt'])}
        with self.db:
            self.db.execute('INSERT INTO events VALUES(?,?,?)',(row['id'],sequence,json.dumps(event,ensure_ascii=False)))
            if event['type']=='job.status':self.db.execute('UPDATE jobs SET status=? WHERE id=?',(event['payload']['status'],row['id']))
        return event

def create_app(db_path=None, tokens=None, interval=.25):
    allowed=tokens or [t for t in os.environ.get('SMARTBRIDGE_API_TOKENS','').split(',') if t]
    if not allowed:raise RuntimeError('Set SMARTBRIDGE_API_TOKENS to a server-only bearer token before starting')
    store=Store(db_path or os.environ.get('SMARTBRIDGE_EVENT_DB','backend/.data/events.sqlite'))
    bearer=HTTPBearer()
    def auth(credential:HTTPAuthorizationCredentials=Depends(bearer)):
        if credential.credentials not in allowed:raise HTTPException(401,'Invalid bearer token')
        return hashlib.sha256(credential.credentials.encode()).hexdigest()
    async def worker():
        while True:
            rows=store.db.execute("SELECT * FROM jobs WHERE status='running'").fetchall()
            for row in rows:
                count=store.db.execute('SELECT COUNT(*) FROM events WHERE jobId=?',(row['id'],)).fetchone()[0]
                plan=json.loads(row['plan'])
                if count<len(plan):
                    event = plan[count]
                    due = event.get('t_ms', 0)
                    elapsed = (datetime.now(timezone.utc) - datetime.fromisoformat(row['createdAt'].replace('Z', '+00:00'))).total_seconds() * 1000
                    if elapsed >= due: store.emit(row,event)
            await asyncio.sleep(interval)
    @asynccontextmanager
    async def lifespan(app):
        task=asyncio.create_task(worker())
        yield
        task.cancel()
        try:await task
        except asyncio.CancelledError:pass
        store.db.close()
    app=FastAPI(title='SmartBridge live event service',version='1.0.0',lifespan=lifespan)
    app.state.store=store
    app.add_middleware(CORSMiddleware,allow_origins=os.environ.get('SMARTBRIDGE_CORS_ORIGINS','http://localhost:4174').split(','),allow_methods=['GET','POST'],allow_headers=['Authorization','Content-Type','Last-Event-ID'])
    @app.post('/api/v1/analyses',status_code=202)
    async def create(body:JobInput,owner=Depends(auth)):
        id='job-'+str(uuid.uuid4());created=now()
        with store.db:store.db.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?)',(id,owner,body.bridgeId,created,'running',json.dumps(plan_for(body))))
        return dict(id=id,bridgeId=body.bridgeId,createdAt=created,status='running',engine='stub')
    @app.get('/api/v1/analyses/{jobId}')
    async def get_job(jobId:str,owner=Depends(auth)):
        row=store.job(jobId,owner);events=store.events(jobId)
        return dict(id=jobId,bridgeId=row['bridgeId'],createdAt=row['createdAt'],status=row['status'],sequence=len(events),progress=events[-1]['progress'] if events else 0,engine='stub')
    @app.post('/api/v1/analyses/{jobId}/cancel')
    async def cancel(jobId:str,owner=Depends(auth)):
        row=store.job(jobId,owner)
        if row['status']=='running':
            events=store.events(jobId);last=events[-1] if events else None
            store.emit(row,dict(type='job.status',step=last['step'] if last else 'geometry',progress=last['progress'] if last else 0,message='Cancelled by user',payload=dict(status='cancelled',reason='Cancelled by user')))
        return dict(status=store.job(jobId,owner)['status'])
    @app.get('/api/v1/analyses/{jobId}/events')
    async def event_stream(jobId:str,request:Request,after:int=Query(default=0,ge=0),last_event_id:str|None=Header(default=None),owner=Depends(auth)):
        store.job(jobId,owner)
        try:cursor=int(last_event_id) if last_event_id is not None else after
        except ValueError:raise HTTPException(422,'Last-Event-ID must be an integer')
        count=store.db.execute('SELECT COUNT(*) FROM events WHERE jobId=?',(jobId,)).fetchone()[0]
        if cursor<0:raise HTTPException(422,'Sequence must be nonnegative')
        if cursor>count:raise HTTPException(409,'Sequence is beyond the durable event log')
        async def generate():
            nonlocal cursor
            idle=0
            while not await request.is_disconnected():
                events=store.events(jobId,cursor)
                for event in events:
                    cursor=event['sequence']
                    yield f'id: {cursor}\nevent: progress\ndata: {json.dumps(event,ensure_ascii=False)}\n\n'
                if store.job(jobId,owner)['status']!='running' and not store.events(jobId,cursor):return
                idle+=1
                if idle%100==0:yield ': heartbeat\n\n'
                await asyncio.sleep(.1)
        return StreamingResponse(generate(),media_type='text/event-stream',headers={'Cache-Control':'no-cache','X-Accel-Buffering':'no'})
    return app
