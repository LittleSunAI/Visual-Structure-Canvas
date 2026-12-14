const FIXED_NOTIFICATION = Object.freeze({title:"Visual Structure Canvas", body:"Запрос требует внимания"});

class OperationNotificationService {
  constructor({operationService, isAppActive = () => true, showNotification = () => null, openOwner = () => {}} = {}) {
    this.operationService=operationService;this.isAppActive=isAppActive;this.showNotification=showNotification;this.openOwner=openOwner;this.pending=new Set();
  }
  async handle(projectRoot,record){
    const episode=record?.redNotificationEpisodeId;
    if(!episode||record.redNotificationDeliveredAt||this.pending.has(episode)||this.isAppActive()||!["error","lost"].includes(record.result))return false;
    this.pending.add(episode);
    try{
      const notification=this.showNotification({...FIXED_NOTIFICATION});
      notification?.on?.("click",()=>this.openOwner(record.ownerRef));
      notification?.show?.();
      await this.operationService.event(projectRoot,record.operationId,{type:"notification-delivered",sourceEventId:`notification:${episode}`,episodeId:episode});
      return true;
    }finally{this.pending.delete(episode);}
  }
}

module.exports={OperationNotificationService,FIXED_NOTIFICATION};
