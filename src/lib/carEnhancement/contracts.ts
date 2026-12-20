import { z } from 'zod';
import type { ModelSummary } from '../carModels/carModelStore';
import type { Corner } from '../carModels/modelRules';
import type { Vec3 } from '../carModels/matrix';

export const AGENTS = ['director','inspect','geometry','rig','tires','paint','glass','lights','lod','render','vision','refine','validate'] as const;
export type Agent = typeof AGENTS[number];
export const LODS = ['ultra','high','medium','low','minimal'] as const;
export type EnhancedAsset = {revisionId:number,urls:Partial<Record<typeof LODS[number],string>>,rigged:boolean,wheels:Partial<Record<Corner,{center:Vec3,radius:number,width:number}>>};
const unit = z.number().min(0).max(1);
const coord = z.number().min(-20).max(20);
export const settingsSchema = z.object({
  geometry:z.boolean(), rig:z.boolean(), tires:z.boolean(), paint:z.boolean(), glass:z.boolean(), lights:z.boolean(),
  interior:z.boolean(), lod:z.boolean(), vision:z.boolean(), refine:z.boolean(),
  metallic:unit, roughness:unit, clearcoat:unit, clearcoatRoughness:unit, carbon:unit, reflections:unit,
  tint:unit, tireWear:unit, baseColor:z.string().regex(/^$|^#[0-9a-f]{6}$/i),
  textureSize:z.number().int().min(256).max(4096), triangleBudget:z.number().int().min(2000).max(400000),
  maxIterations:z.number().int().min(0).max(5), model:z.string().max(120).regex(/^[\w.:/-]*$/),
  engine:z.enum(['CYCLES','EEVEE']), renderSize:z.number().int().min(256).max(2048),
  assignments:z.record(z.string().min(1).max(200),z.string().regex(/^(body|(LF|RF|LR|RR):(tire|rim|spoke|centerLock|rotor|caliper|hub))$/)),
  pivots:z.record(z.string().regex(/^(LF|RF|LR|RR)$/),z.tuple([coord,coord,coord]))
});
export type Settings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS:Settings = {
  geometry:true,rig:true,tires:true,paint:true,glass:true,lights:true,interior:true,lod:true,vision:true,refine:true,
  metallic:0.32,roughness:0.29,clearcoat:0.8,clearcoatRoughness:0.13,carbon:0.45,reflections:0.8,tint:0.42,tireWear:0,baseColor:'',
  textureSize:2048,triangleBudget:350000,maxIterations:3,model:'',engine:'CYCLES',renderSize:768,assignments:{},pivots:{}
};
export const PRESETS:Record<string,Settings> = {
 'Broadcast Quality':DEFAULT_SETTINGS,
 'Original Preservation':{...DEFAULT_SETTINGS,geometry:false,paint:false,glass:false,tires:false,lights:false,refine:false},
 'Balanced Realism':{...DEFAULT_SETTINGS,triangleBudget:150000,textureSize:1024,maxIterations:1},
 'Maximum Realism':{...DEFAULT_SETTINGS,triangleBudget:400000,textureSize:4096,renderSize:1536},
 'Performance Optimized':{...DEFAULT_SETTINGS,triangleBudget:60000,textureSize:1024,interior:false,refine:false},
 Custom:{...DEFAULT_SETTINGS}
};
export type Execution = {agent:Agent,status:string,progress:number,message:string,startedAt:string,updatedAt:string,logs:string[],output:unknown};
export type Revision = {
 id:number,modelId:number,sourceHash:string,createdAt:string,createdBy:number,approvedBy:number|null,publishedBy:number|null,publishedAt:string|null,
 status:'draft'|'queued'|'processing'|'needs_review'|'validated'|'validation_failed'|'failed'|'canceled',
 approval:'pending'|'approved'|'rejected'|'archived',published:boolean,basePublication:number,
 settings:Settings,agents:Agent[],executions:Execution[],error:string,iteration:number,best:boolean,
 artifacts:{name:string,url:string,bytes:number,sha256:string}[],asset:EnhancedAsset|null,
 report:{inspection?:{meshes?:{name:string}[],warnings?:string[],[key:string]:unknown},validation?:{passed:boolean,errors:string[],warnings:string[]},[key:string]:unknown}
};
export type StudioState = {
 models:(ModelSummary & {matrix:number[],originalUrl:string})[],modelId:number|null,
 publishedId:number|null,publication:number,revisions:Revision[],presets:Record<string,Settings>,paused:boolean,
 workers:{id:string,online:boolean,lastSeen:string,capabilities:Record<string,unknown>}[]
};
export type StudioCommand =
 | {action:'run'|'draft',modelId:number,settings:Settings,agents:Agent[]}
 | {action:'preset',name:string,settings:Settings}
 | {action:'pause',paused:boolean}
 | {action:'approve'|'reject'|'cancel'|'archive',revisionId:number}
 | {action:'publish'|'restore',revisionId:number,publication:number};
