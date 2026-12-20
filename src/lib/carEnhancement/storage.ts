import { createHash } from 'node:crypto';
import { query } from '../db';
import { isLiveServer } from '../serverEnvironment';
import { carModelStore } from '../carModels/carModelStorage';
import { checkGlb, GLB_LIMITS } from '../carModels/glb';
import { requireStudio } from './rules';

export async function readChecked(key:string,hash:string){
 const store=carModelStore();
 requireStudio(store,'Configure car model storage');
 const {body}=await store.stream(key);
 const bytes=Buffer.from(await new Response(body).arrayBuffer());
 requireStudio(createHash('sha256').update(bytes).digest('hex')===hash,'Model content hash mismatch');
 return bytes;
}
export async function checkAssets(id:number){
 const files=await query(`SELECT a.* FROM racingcoach."CarEnhancementArtifacts" a JOIN racingcoach."CarEnhancementValidation" v USING(revision)
 WHERE revision=$1 AND v.passed AND a.name LIKE '%.glb'`,[id]);
 requireStudio(files.some(f=>f.name==='ultra.glb'),'Missing validated model');
 for(const file of files)await readChecked(file.storage_key,file.sha256);
}
export async function writeArtifact(id:number,name:string,data:string){
 const store=carModelStore();
 requireStudio(store,'Configure car model storage');
 const bytes=Buffer.from(data,'base64');
 requireStudio(bytes.length>0&&bytes.length<=GLB_LIMITS.bytes,'Invalid artifact size');
 let info=null;
 if(name.endsWith('.glb')){
   const result=checkGlb(bytes);
   requireStudio(result.ok,'Invalid or unsupported GLB');
   info=result.info;
 }else{
   requireStudio(bytes.length<=12*1024*1024&&bytes.length>=24&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'
     &&bytes.readUInt32BE(16)<=4096&&bytes.readUInt32BE(20)<=4096,'Invalid image');
 }
 const hash=createHash('sha256').update(bytes).digest('hex');
 const key='car-enhancements/'+(isLiveServer()?'production':'development')+'/'+id+'/'+hash+'/'+name;
 await store.put(key,bytes);
 return {key,hash,size:bytes.length,info};
}
