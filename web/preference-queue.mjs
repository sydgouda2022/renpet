// Serial, revision-checked preference writes with three-way leaf merging.
const clone=value=>structuredClone(value);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const leaves=(value,prefix='',out={})=>{
 for(const [key,v] of Object.entries(value||{})){
  const path=prefix?prefix+'.'+key:key;
  if(v&&typeof v==='object'&&!Array.isArray(v))leaves(v,path,out);else out[path]=v;
 }
 return out;
};
const assign=(object,path,value)=>{
 const keys=path.split('.'),last=keys.pop();let at=object;
 for(const key of keys)at=at[key]??={};
 if(value===undefined)delete at[last];else at[last]=value;
};
export class PreferenceQueue{
 constructor({initial,revision,read,write,isConflict,onConflict}){
  this.committed=clone(initial);this.desired=clone(initial);this.revision=revision;
  Object.assign(this,{read,write,isConflict,onConflict});this.tail=Promise.resolve();this.unsaved=new Map();
 }
 enqueue(next){
  const before=leaves(this.desired),after=leaves(next);
  const patch=Object.keys({...before,...after}).filter(key=>!same(before[key],after[key]))
   .map(key=>({key,value:after[key]}));
  this.desired=clone(next);
  const operation=async()=>{
   const combined=new Map([...this.unsaved,...patch.map(change=>[change.key,change])]);
   const changes=[...combined.values()];
   if(!changes.length)return clone(this.committed);
   let base=clone(this.committed),candidate=clone(base);
   changes.forEach(({key,value})=>assign(candidate,key,value));
   try{
   for(let attempt=0;attempt<4;attempt++){
    try{
     await this.write(candidate,this.revision);this.revision++;
     this.committed=clone(candidate);this.unsaved.clear();return clone(candidate);
    }catch(error){
     if(!this.isConflict(error))throw error;
     const remote=await this.read();
     const baseLeaves=leaves(base),remoteLeaves=leaves(remote.value);
     const conflicts=changes.filter(({key,value})=>!same(baseLeaves[key],remoteLeaves[key])&&!same(value,remoteLeaves[key]));
     const choice=conflicts.length?await this.onConflict({conflicts,local:candidate,remote:remote.value}):'local';
     this.revision=remote.revision;candidate=clone(remote.value);
     for(const {key,value} of changes)if(choice==='local'||!conflicts.some(c=>c.key===key))assign(candidate,key,value);
     base=clone(remote.value);
    }
   }
   throw Error('Preference contention');
   }catch(error){this.unsaved=combined;throw error;}
  };
  const job=this.tail.then(operation);this.tail=job.catch(()=>{});return job;
 }
}
