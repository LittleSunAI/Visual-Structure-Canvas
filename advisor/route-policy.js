'use strict';

// Reuse existing preparations as provenance. This adds neither a task registry
// nor another permission axis: only route may inherit from the agreed parent;
// answering and in-tool continuation always retain the current task's policy.
function forPreparation(policy,document,preparation,preparations,{seen=new Set(),depth=0}={}){
 const address={projectId:preparation.projectId,workItemId:preparation.workItemId||preparation.id},own=policy.resolveEntries(document,address);
 const result={...own,routeAddress:address};
 if(!preparation.continuationOf)return result;
 const denied=code=>({...result,effective:{...own.effective,route:'ask'},sources:{...own.sources,route:{unavailable:true,code}},routeUnavailable:code});
 if(depth>=32||seen.has(preparation.id))return denied('ADVISOR_ROUTE_ORIGIN_INVALID');
 const parent=preparations.find(e=>e.kind==='assistant-preparation'&&e.id===preparation.continuationOf);
 if(!parent||parent.state!=='accepted'||parent.projectId!==preparation.projectId||parent.accountGeneration!==preparation.accountGeneration||parent.accountGeneration!==policy.runtime.accountGeneration())return denied('ADVISOR_ROUTE_ORIGIN_INVALID');
 // An explicit setting on this task wins, including ask and conflicts. Its
 // expiry/revocation deliberately restores the still-valid enclosing policy.
 const nextSeen=new Set(seen);nextSeen.add(preparation.id);
 const inherited=forPreparation(policy,document,parent,preparations,{seen:nextSeen,depth:depth+1});
 if(inherited.routeUnavailable)return denied(inherited.routeUnavailable);
 if(own.entries.some(e=>e.scope.kind==='work-item'&&e.scope.workItemId===address.workItemId&&Object.hasOwn(e.decisions,'route')))return result;
 const source=inherited.sources.route,entry=inherited.entries.find(e=>e.id===source?.id);
 // Project/global decisions are already resolved for the current project.
 if(!entry||entry.scope.kind!=='work-item')return result;
 return {...result,effective:{...own.effective,route:inherited.effective.route},sources:{...own.sources,route:source},entries:[...own.entries,...(own.entries.some(e=>e.id===entry.id)?[]:[entry])],routeAddress:inherited.routeAddress,routeOrigin:{draftId:parent.id,...inherited.routeAddress}};
}

module.exports={forPreparation};
