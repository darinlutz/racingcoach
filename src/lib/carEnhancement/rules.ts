import { z } from 'zod';
import { AGENTS, settingsSchema, type Agent, type Settings } from './contracts.ts';
const id=z.number().int().positive().max(2147483647);
export const commandSchema = z.union([
 z.object({action:z.enum(['run','draft']),modelId:id,settings:settingsSchema,agents:z.array(z.enum(AGENTS)).min(1).max(AGENTS.length)}),
 z.object({action:z.literal('pause'),paused:z.boolean()}),
 z.object({action:z.literal('preset'),name:z.string().trim().min(1).max(80),settings:settingsSchema}),
 z.object({action:z.enum(['approve','reject','cancel','archive']),revisionId:id}),
 z.object({action:z.enum(['publish','restore']),revisionId:id,publication:z.number().int().nonnegative()})
]);
export class StudioError extends Error {}
export function requireStudio(condition:unknown,message:string):asserts condition {
 if(!condition) throw new StudioError(message);
}
// Every independent run starts from immutable source bytes. Rebuild prerequisites for review and release.
export function stages(selected:Agent[],settings:Settings){
 const wanted=new Set(selected);
 wanted.add('inspect');
 if(wanted.has('refine')) wanted.add('vision');
 if(wanted.has('vision')) wanted.add('render');
 if(wanted.has('validate')||wanted.has('render')||wanted.has('lod')){
   for(const name of ['geometry','rig','tires','paint','glass','lights','lod'] as const)
     if(settings[name])wanted.add(name);
 }
 if(wanted.has('refine'))wanted.add('validate');
 return AGENTS.filter(a=>wanted.has(a));
}
