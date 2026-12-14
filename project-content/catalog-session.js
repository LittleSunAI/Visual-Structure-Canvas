(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ContentCatalogSession = api;
})(typeof globalThis === "undefined" ? this : globalThis, function() {
  "use strict";
  class CatalogSession {
    constructor({api, onChange = () => {}}) {this.api = api; this.onChange = onChange; this.current = null; this.generation = 0;}
    detach() {this.generation += 1; this.current = null;}
    valid(owner) {return this.current === owner && owner.generation === this.generation;}
    async open(binding, taskId) {
      if (!binding?.projectId || !Number.isSafeInteger(binding.contextEpoch) || !taskId) throw new TypeError("Content view requires an addressed project and task.");
      const owner = {binding: {...binding}, taskId, generation: ++this.generation, detail: null, layout: null, materials: [], addresses: new Map(), cursor: null, revision: null, coverage: null, loaded: false, exhausted: false, loading: false, error: null};
      this.current = owner; this.onChange(owner);
      try {
        const [detail, layout] = await Promise.all([this.api.read({type: "task", taskId}, owner.binding), this.api.read({type: "layout", taskId}, owner.binding)]);
        if (!this.valid(owner)) return {status: "superseded"};
        owner.detail = detail; owner.layout = layout; this.onChange(owner);
        await this.loadMore(owner); return this.valid(owner) ? {status: owner.error ? "partial" : "loaded", owner} : {status: "superseded"};
      } catch (error) {if (!this.valid(owner)) return {status: "superseded"}; owner.error = error; this.onChange(owner); return {status: "failed", owner};}
    }
    loadMore(owner = this.current) {
      if (!owner || !this.valid(owner) || owner.exhausted) return Promise.resolve({status: "idle"});
      if (owner.pending) return owner.pending;
      owner.loading = true; owner.error = null;
      owner.pending = (async () => {
        try {
          const page = await Promise.resolve().then(() => this.api.read({type: "catalog-page", options: {cursor: owner.cursor, limit: 250}}, owner.binding));
          if (!this.valid(owner)) return {status: "superseded"};
          if (!Array.isArray(page.materials) || owner.revision !== null && owner.revision !== page.revision) throw Object.assign(Error("Каталог изменился. Обновите список; прежний отбор сохранён."), {code: "CONTENT_STALE_CURSOR"});
          const seen = new Set(owner.materials.map(item => item.materialId));
          for (const item of page.materials) {
            if (!item?.materialId || seen.has(item.materialId)) throw Object.assign(Error("Каталог содержит повторный материал."), {code: "CONTENT_CATALOG_CORRUPT"});
            seen.add(item.materialId);
          }
          const offset = owner.cursor?.offset || 0;
          page.materials.forEach((item, index) => owner.addresses.set(item.materialId, {catalogRevision: page.revision, catalogOffset: offset + index}));
          owner.materials.push(...page.materials); owner.revision = page.revision; owner.coverage = page.coverage;
          owner.cursor = page.nextCursor; owner.loaded = true; owner.exhausted = page.nextCursor === null;
          return {status: "loaded"};
        } catch (error) {if (!this.valid(owner)) return {status: "superseded"}; owner.error = error; return {status: "partial"};}
        finally {owner.pending = null; owner.loading = false; if (this.valid(owner)) this.onChange(owner);}
      })();
      this.onChange(owner); return owner.pending;
    }
    refreshDetail(owner=this.current){
      if(!owner||!this.valid(owner))return Promise.resolve({status:"superseded"});
      if(owner.refreshingDetail)return owner.refreshingDetail;
      owner.refreshingDetail=(async()=>{
        try{
          const detail=await this.api.read({type:"task",taskId:owner.taskId},owner.binding);
          if(!this.valid(owner))return {status:"superseded"};
          if(detail?.task?.id!==owner.taskId||!Number.isSafeInteger(detail.task.revision)||detail.task.revision<1)throw Object.assign(Error("Данные относятся к другой задаче или редакции."),{code:"CONTENT_TARGET_MISMATCH"});
          // A save ACK can arrive while this read is pending. Keep its newer
          // native revision and all independent local drafts/catalog/layout.
          if(detail.task.revision>(owner.detail?.task?.revision||0))owner.detail=detail;
          owner.detailError=null;return {status:"loaded"};
        }catch(error){if(!this.valid(owner))return {status:"superseded"};owner.detailError=error;return {status:"failed"};}
        finally{if(this.valid(owner))this.onChange(owner);}
      })().finally(()=>{owner.refreshingDetail=null;});return owner.refreshingDetail;
    }
    refreshCatalog(owner=this.current){
      if(!owner||!this.valid(owner))return Promise.resolve({status:"superseded"});
      if(owner.refreshingCatalog)return owner.refreshingCatalog;
      owner.refreshingCatalog=(async()=>{
        if(owner.pending)await owner.pending;
        if(!this.valid(owner))return {status:"superseded"};
        // Keep task drafts, layout/selection and the addressed UI owner. Only
        // catalog pages/locators are renewed after a proven native publication.
        Object.assign(owner,{materials:[],addresses:new Map(),cursor:null,revision:null,coverage:null,loaded:false,exhausted:false,error:null});
        return this.loadMore(owner);
      })().finally(()=>{owner.refreshingCatalog=null;});return owner.refreshingCatalog;
    }
    address(materialId, owner = this.current) {
      if (!owner || !this.valid(owner) || !owner.addresses.has(materialId)) return null;
      return {taskId: owner.taskId, materialId, ...owner.addresses.get(materialId)};
    }
  }
  return {CatalogSession};
});
