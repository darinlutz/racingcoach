import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { query, transaction } from '../db';
import { normalizationMatrix } from '../carModels/matrix';
import { AGENTS, LODS, settingsSchema } from './contracts';
import { requireStudio } from './rules';
import { ensureStudio } from './schema';
import { readChecked, writeArtifact } from './storage';
import { claimPrepare, failPrepare, finishPrepare, prepareSource } from '../vehicleGeneration/prepareQueue';

const object=z.record(z.string(),z.unknown());
const reportSchema=z.object({
 inspection:z.object({rigged:z.boolean().optional(),wheels:object.optional()}).passthrough(),
 validation:z.object({passed:z.boolean(),errors:z.array(z.string()),warnings:z.array(z.string()),sourcePreserved:z.boolean().optional()}).passthrough()
}).passthrough();
const requestSchema=z.object({
 workerId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
 action:z.enum(['heartbeat','claim','pulse','progress','source','artifact','finish','next','fail',
  'prepareClaim','prepareSource','prepareFinish','prepareFail'])
});
const leaseSchema=z.object({jobId:z.number().int().positive(),token:z.string().length(64)});
const progressSchema=z.object({agent:z.enum(AGENTS),status:z.enum(['running','completed','failed','skipped']),progress:z.number().min(0).max(100),
 message:z.string().max(2000),output:z.unknown().optional()});
const artifactSchema=z.object({name:z.string().regex(/^(?:(?:original|enhanced)-[\w-]{1,60}\.png|(?:ultra|high|medium|low|minimal)\.glb)$/),data:z.string()});
const lease="now()+interval '90 seconds'";
async function claim(c:PoolClient,worker:string,id?:number){
 const {rows:[control]}=await c.query('SELECT paused FROM racingcoach."CarEnhancementQueue" FOR SHARE');
 if(control.paused)return {job:null};
 await c.query(`UPDATE racingcoach."CarEnhancementJobs" SET status='failed',error='Worker disconnected three times',ended=now(),token=NULL
 WHERE status='processing' AND expires<now() AND attempts>=3`);
 const {rows:[r]}=await c.query(`SELECT r.* FROM racingcoach."CarEnhancementJobs" j JOIN racingcoach."CarEnhancements" r ON r.id=j.id
 WHERE ($1::int IS NULL OR j.id=$1) AND (j.status='queued' OR (j.status='processing' AND j.expires<now()))
 ORDER BY j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`,[id??null]);
 if(!r)return {job:null};
 const token=randomBytes(32).toString('hex');
 await c.query(`UPDATE racingcoach."CarEnhancementJobs" SET status='processing',worker=$2,token=$3,expires=${lease},
 started=now(),attempts=attempts+1,capabilities=(SELECT capabilities FROM racingcoach."CarEnhancementWorkers" WHERE id=$2) WHERE id=$1`,[r.id,worker,token]);
 // An interrupted upload cannot be included in the new attempt's validation.
 await c.query('DELETE FROM racingcoach."CarEnhancementArtifacts" WHERE revision=$1',[r.id]);
 await c.query('DELETE FROM racingcoach."CarEnhancementExecutions" WHERE job=$1',[r.id]);
 const {normalization,bounds,anchors}=r.source_config;
 return {job:{jobId:r.id,token,sha256:r.source_hash,settings:r.settings,agents:r.agents,iteration:r.iteration,anchors,matrix:normalizationMatrix(normalization,bounds)}};
}
export async function workerAction(raw:unknown){
 const {workerId,action}=requestSchema.parse(raw);
 await ensureStudio();
 if(action==='heartbeat'){
   const {capabilities}=z.object({capabilities:object}).parse(raw);
   await query(`INSERT INTO racingcoach."CarEnhancementWorkers" VALUES($1,now(),$2)
    ON CONFLICT(id) DO UPDATE SET seen=now(),capabilities=EXCLUDED.capabilities`,[workerId,capabilities]);
   return {ok:true};
 }
 if(action==='claim')return transaction(c=>claim(c,workerId));
 // Generated models' automatic cleanup (vehicleGeneration/prepareQueue.ts), leased by car path and token
 if(action==='prepareClaim')return claimPrepare(workerId);
 if(action==='prepareSource')return prepareSource(raw,workerId);
 if(action==='prepareFinish')return finishPrepare(raw,workerId);
 if(action==='prepareFail')return failPrepare(raw,workerId);
 const {jobId:id,token}=leaseSchema.parse(raw);
 const args=[id,workerId,token];
 const valid="j.id=$1 AND j.worker=$2 AND j.token=$3 AND j.status='processing' AND j.expires>now()";
 if(action==='pulse'){
   const rows=await query(`UPDATE racingcoach."CarEnhancementJobs" j SET expires=${lease} WHERE ${valid} RETURNING id`,args);
   return {canceled:!rows.length};
 }
 // Storage I/O happens outside database locks. Check ownership again before attaching the object.
 const artifact=action==='artifact'?artifactSchema.parse(raw):null;
 if(action==='source'||artifact){
   const [source]=await query(`SELECT m.storage_key,r.source_hash FROM racingcoach."CarEnhancementJobs" j JOIN racingcoach."CarEnhancements" r ON r.id=j.id
     JOIN racingcoach."CarModelAssets" m ON m.id=r.model_id WHERE ${valid}`,args);
   requireStudio(source,'Invalid job lease');
   if(action==='source')return {data:(await readChecked(source.storage_key,source.source_hash)).toString('base64')};
 }
 const file=artifact?await writeArtifact(id,artifact.name,artifact.data):null;
 return transaction(async c=>{
   const {rows:[r]}=await c.query(`SELECT r.* FROM racingcoach."CarEnhancementJobs" j JOIN racingcoach."CarEnhancements" r ON r.id=j.id WHERE ${valid} FOR UPDATE OF j`,args);
   if(!r&&action==='progress')return {canceled:true};
   requireStudio(r,'Invalid job lease');
   if(file&&artifact){
     await c.query(`INSERT INTO racingcoach."CarEnhancementArtifacts" VALUES($1,$2,$3,$4,$5,$6)`,[id,artifact.name,file.key,file.hash,file.size,file.info]);
     return {ok:true};
   }
   if(action==='progress'){
     const p=progressSchema.parse(raw);
     requireStudio(r.agents.includes(p.agent),'Stage not requested');
     await c.query(`INSERT INTO racingcoach."CarEnhancementExecutions" AS e(job,agent,status,progress,message,output,logs)
      VALUES($1,$2,$3,$4,$5,$6,jsonb_build_array($5::text)) ON CONFLICT(job,agent) DO UPDATE SET
      status=$3,progress=$4,message=$5,output=coalesce($6,e.output),updated=now(),
      logs=(CASE WHEN jsonb_array_length(e.logs)>=100 THEN e.logs-0 ELSE e.logs END)||EXCLUDED.logs`,
      [id,p.agent,p.status,Math.round(p.progress),p.message,p.output===undefined?null:JSON.stringify(p.output)]);
     return {canceled:false};
   }
   if(action==='fail'){
     const {message}=z.object({message:z.string().max(2000)}).parse(raw);
     await c.query(`UPDATE racingcoach."CarEnhancementJobs" SET status='failed',error=$2,token=NULL,ended=now() WHERE id=$1`,[id,message]);
     return {ok:true};
   }
   const {report}=z.object({report:reportSchema}).parse(raw);
   const v=report.validation;
   const {rows:files}=await c.query('SELECT name,sha256,info FROM racingcoach."CarEnhancementArtifacts" WHERE revision=$1',[id]);
   const validate=r.agents.includes('validate');
   if(validate){
     for(const level of r.settings.lod&&r.agents.includes('lod')?LODS:['ultra']){
       const file=files.find(f=>f.name===level+'.glb');
       if(!file?.info)v.errors.push('Missing '+level+' model');
       const digest=(report.lods as Record<string,{sha256?:string}>)?.[level]?.sha256;
       if(digest&&digest!==file?.sha256)v.errors.push('Changed '+level+' model');
     }
     if(v.sourcePreserved===false||(report.sourceHash&&report.sourceHash!==r.source_hash))v.errors.push('Source mismatch');
     if(r.agents.includes('rig')&&!report.inspection.rigged)v.errors.push('Review wheel assignments and pivots');
     if(report.inspection.rigged){
       const wheel=z.object({center:z.tuple([z.number(),z.number(),z.number()]),radius:z.number().positive(),width:z.number().positive()});
       if(!z.object({LF:wheel,RF:wheel,LR:wheel,RR:wheel}).safeParse(report.inspection.wheels).success)v.errors.push('Incomplete wheel metadata');
     }
   }
   v.passed=validate&&v.passed&&!v.errors.length;
   await c.query('UPDATE racingcoach."CarEnhancements" SET report=$2 WHERE id=$1',[id,report]);
   await c.query('INSERT INTO racingcoach."CarEnhancementValidation"(revision,passed,report) VALUES($1,$2,$3)',[id,v.passed,v]);
   await c.query(`UPDATE racingcoach."CarEnhancementJobs" SET status=$2,token=NULL,ended=now() WHERE id=$1`,[id,v.passed?'validated':validate?'validation_failed':'needs_review']);
   if(action==='next'&&v.passed&&r.agents.includes('refine')&&r.settings.refine&&r.iteration<r.settings.maxIterations){
     const {settings}=z.object({settings:settingsSchema}).parse(raw);
     settings.maxIterations=r.settings.maxIterations;
     const {rows:[next]}=await c.query(`INSERT INTO racingcoach."CarEnhancements"(model_id,source_hash,source_config,settings,agents,created_by,base_publication,iteration,root_id)
       SELECT model_id,source_hash,source_config,$2,agents,created_by,base_publication,iteration+1,COALESCE(root_id,id) FROM racingcoach."CarEnhancements" WHERE id=$1 RETURNING id`,[id,settings]);
     await c.query(`INSERT INTO racingcoach."CarEnhancementJobs"(id,status) VALUES($1,'queued')`,[next.id]);
     return claim(c,workerId,next.id);
   }
   return {ok:true,job:null};
 });
}
