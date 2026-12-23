import type { PoolClient } from 'pg';
import { query, transaction } from '../db';
import { listCarModels } from '../carModels/carModelStore';
import { modelFileUrl } from '../carModels/modelRules';
import { normalizationMatrix } from '../carModels/matrix';
import { LODS, PRESETS, type EnhancedAsset, type Revision, type StudioState, type StudioCommand } from './contracts';
import { ensureStudio } from './schema';
import { requireStudio, stages } from './rules';
import { checkAssets } from './storage';

const artifacts = `COALESCE((SELECT json_agg(json_build_object('name',a.name,'bytes',a.bytes,'sha256',a.sha256)
  ORDER BY a.name) FROM racingcoach."CarEnhancementArtifacts" a WHERE a.revision=r.id),'[]') AS artifacts`;
const url = (id:number,name:string,hash:string)=>'/api/car-enhancements/'+id+'/'+name+'?v='+hash;
function assetOf(r:Pick<Revision,'id'|'report'|'artifacts'>):EnhancedAsset|null{
 const urls:EnhancedAsset['urls']={};
 for(const level of LODS){
   const a=r.artifacts.find(a=>a.name===level+'.glb');
   if(a)urls[level]=url(r.id,a.name,a.sha256);
 }
 const inspection=r.report.inspection;
 return urls.ultra?{revisionId:r.id,urls,rigged:inspection?.rigged===true,wheels:(inspection?.wheels??{}) as EnhancedAsset['wheels']}:null;
}
export const matchesSource = `m.sha256=r.source_hash AND r.source_config=jsonb_build_object('normalization',m.normalization,'anchors',m.wheel_anchors,'bounds',m.raw_bounds)`;
export const liveCondition = `m.active AND m.status='approved' AND r.approval='approved' AND ${matchesSource}
 AND r.id=(SELECT p.revision FROM racingcoach."CarEnhancementPublications" p WHERE p.model_id=m.id ORDER BY p.id DESC LIMIT 1)`;
export async function publishedEnhancement(modelId:number){
 await ensureStudio();
 const [r]=await query<Revision>(`SELECT r.id,jsonb_build_object('inspection',jsonb_build_object('rigged',r.report#>'{inspection,rigged}','wheels',r.report#>'{inspection,wheels}')) AS report,${artifacts}
 FROM racingcoach."CarModelAssets" m JOIN racingcoach."CarEnhancements" r ON m.id=r.model_id WHERE m.id=$1 AND ${liveCondition}`,[modelId]);
 return r?assetOf(r):null;
}
// A generated car's earlier versions once the Mac has prepared a later one: the raw Meshy model (one mesh, one
// material, no separate wheels) and any earlier prepare. Enhancing them can only fail validation, so the studio
// leaves them out and sends a request for one to the version that replaced it. An active version is never hidden.
const REPLACED_SQL=`SELECT old.id,prep.id AS "useId",prep.version FROM racingcoach."VehicleGenerationPilot" p
 JOIN racingcoach."CarModelAssets" prep ON prep.id=p.prepared_model_id
 JOIN racingcoach."CarModelAssets" old ON old.car_id=prep.car_id AND old.version<prep.version AND NOT old.active`;
type Replaced={id:number,useId:number,version:number};
export async function studioState(requested:number):Promise<StudioState>{
 await ensureStudio();
 const replaced=new Map((await query<Replaced>(REPLACED_SQL)).map(r=>[r.id,r.useId]));
 requested=replaced.get(requested)??requested;
 const models=(await listCarModels()).filter(m=>!replaced.has(m.id))
   .map(m=>({...m,matrix:normalizationMatrix(m.normalization,m.rawBounds),originalUrl:modelFileUrl(m.id,m.sha256)}));
 const modelId=(models.find(m=>m.id===requested)??models.find(m=>/720s.*gt3.*evo/i.test(m.carName)&&m.active)??models.find(m=>/720s.*gt3.*evo/i.test(m.carName))??models[0])?.id??null;
 const [rows,workers,presets,[queue],[publication]]=await Promise.all([
 query<Revision & {family:number}>(`SELECT r.id,r.model_id AS "modelId",r.source_hash AS "sourceHash",r.settings,r.agents,r.approval,r.report,
 r.created_at AS "createdAt",r.created_by AS "createdBy",r.approved_by AS "approvedBy",r.base_publication AS "basePublication",
 p.published_by AS "publishedBy",p.published_at AS "publishedAt",r.iteration,COALESCE(r.root_id,r.id) AS family,j.status,j.error,
 ${artifacts}, COALESCE((SELECT json_agg(json_build_object('agent',e.agent,'status',e.status,'progress',e.progress,'message',e.message,
 'startedAt',e.started,'updatedAt',e.updated,'output',e.output,'logs',e.logs) ORDER BY e.started)
 FROM racingcoach."CarEnhancementExecutions" e WHERE e.job=r.id),'[]') AS executions
 FROM racingcoach."CarEnhancements" r JOIN racingcoach."CarEnhancementJobs" j ON j.id=r.id
 LEFT JOIN LATERAL (SELECT * FROM racingcoach."CarEnhancementPublications" WHERE revision=r.id ORDER BY id DESC LIMIT 1) p ON true
 WHERE r.model_id=$1 ORDER BY r.id DESC`,[modelId]),
 query<StudioState['workers'][number]>(`SELECT id,seen AS "lastSeen",seen>now()-interval '90 seconds' AS online,capabilities FROM racingcoach."CarEnhancementWorkers" ORDER BY seen DESC LIMIT 20`),
 query('SELECT * FROM racingcoach."CarEnhancementPresets"'),
 query('SELECT paused FROM racingcoach."CarEnhancementQueue"'),
 query('SELECT id,revision FROM racingcoach."CarEnhancementPublications" WHERE model_id=$1 ORDER BY id DESC LIMIT 1',[modelId])]);
 const best=new Map<number,Revision>();
 const score=(r:Revision)=>Number((r.report.vision as {overall?:number})?.overall??-1);
 for(const r of [...rows].reverse()){
   const prior=best.get(r.family);
   if(r.status==='validated'&&(!prior||score(r)>score(prior)))best.set(r.family,r);
 }
 for(const r of rows){
   r.best=best.get(r.family)===r;
   r.published=publication?.revision===r.id;
   r.asset=assetOf(r);
   for(const a of r.artifacts)a.url=url(r.id,a.name,a.sha256);
 }
 return {models,modelId,publishedId:publication?.revision??null,publication:publication?.id??0,revisions:rows,workers,
 paused:queue.paused,presets:{...PRESETS,...Object.fromEntries(presets.map(p=>[p.name,p.settings]))}};
}
async function lockModel(c:PoolClient,id:number){
 const {rows:[m]}=await c.query('SELECT * FROM racingcoach."CarModelAssets" WHERE id=$1 FOR UPDATE',[id]);
 requireStudio(m,'Source model missing');
 const {rows:[p]}=await c.query('SELECT id,revision FROM racingcoach."CarEnhancementPublications" WHERE model_id=$1 ORDER BY id DESC LIMIT 1',[id]);
 return {m,publication:p?.id??0,current:p?.revision};
}
export async function command(cmd:StudioCommand,user:number){
 await ensureStudio();
 if(cmd.action==='publish'||cmd.action==='restore')await checkAssets(cmd.revisionId);
 return transaction(async c=>{
   if(cmd.action==='pause'){
     await c.query('UPDATE racingcoach."CarEnhancementQueue" SET paused=$1',[cmd.paused]);return;
   }
   if(cmd.action==='preset'){
     requireStudio(!Object.hasOwn(PRESETS,cmd.name),'Choose a different preset name');
     await c.query('INSERT INTO racingcoach."CarEnhancementPresets" VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET settings=EXCLUDED.settings',[cmd.name,cmd.settings]);return;
   }
   if('modelId' in cmd){
     const {m,publication}=await lockModel(c,cmd.modelId);
     const {rows:[newer]}=await c.query<Replaced>(REPLACED_SQL+' WHERE old.id=$1',[m.id]);
     requireStudio(!newer,newer?`Version ${m.version} was replaced when the Mac prepared version ${newer.version}. Enhance version ${newer.version}.`:'');
     const {rows:[row]}=await c.query(`INSERT INTO racingcoach."CarEnhancements"(model_id,source_hash,source_config,settings,agents,created_by,base_publication)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[m.id,m.sha256,{normalization:m.normalization,anchors:m.wheel_anchors,bounds:m.raw_bounds},cmd.settings,stages(cmd.agents,cmd.settings),user,publication]);
     await c.query('INSERT INTO racingcoach."CarEnhancementJobs"(id,status) VALUES($1,$2)',[row.id,cmd.action==='run'?'queued':'draft']);return row.id as number;
   }
   const id=cmd.revisionId;
   const {rows:[source]}=await c.query('SELECT model_id FROM racingcoach."CarEnhancements" WHERE id=$1',[id]);
   requireStudio(source,'Revision missing');
   const {m,publication,current}=await lockModel(c,source.model_id);
   const {rows:[r]}=await c.query(`SELECT r.*,j.status,(${matchesSource}) AS fresh FROM racingcoach."CarEnhancements" r
    JOIN racingcoach."CarEnhancementJobs" j ON j.id=r.id JOIN racingcoach."CarModelAssets" m ON m.id=r.model_id WHERE r.id=$1 FOR UPDATE OF r,j`,[id]);
   requireStudio(r&&id!==current,'The published revision is locked');
   if(cmd.action==='cancel'){
     requireStudio(['queued','processing'].includes(r.status),'Job is no longer running');
     await c.query(`UPDATE racingcoach."CarEnhancementJobs" SET status='canceled',token=null,ended=now() WHERE id=$1`,[id]);return;
   }
   if(cmd.action==='reject'||cmd.action==='archive'){
     requireStudio(!['queued','processing'].includes(r.status),'Cancel the job first');
     await c.query('UPDATE racingcoach."CarEnhancements" SET approval=$2 WHERE id=$1',[id,cmd.action==='reject'?'rejected':'archived']);return;
   }
   requireStudio(r.fresh&&r.status==='validated','Validate the current source before approval');
   if(cmd.action==='approve'){
     requireStudio(r.approval==='pending','This revision has already been reviewed');
     await c.query(`UPDATE racingcoach."CarEnhancements" SET approval='approved',approved_by=$2,approved_at=now() WHERE id=$1`,[id,user]);return;
   }
   requireStudio('publication' in cmd&&cmd.publication===publication,'Publication changed. Refresh before continuing.');
   requireStudio(m.active&&m.status==='approved'&&r.approval==='approved','Activate the approved original and approve this revision first');
   if(cmd.action==='restore'){
     requireStudio((await c.query('SELECT 1 FROM racingcoach."CarEnhancementPublications" WHERE revision=$1',[id])).rowCount,'Only previously published versions can be restored');
   }else requireStudio(r.base_publication===publication,'A newer publication exists. Reprocess against the latest version.');
   await c.query('INSERT INTO racingcoach."CarEnhancementPublications"(model_id,revision,published_by,previous) VALUES($1,$2,$3,$4)',[m.id,id,user,current??null]);
 });
}
