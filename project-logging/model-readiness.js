"use strict";
// Lazy initialization for this tool, using the existing shared model catalogue.
// A saved role profile stays exact; no substitution or new catalogue is added.
function withReadyLoggingModels(adapter,catalog){let pending=null;return {run:async request=>{
  if(catalog.getState().status!=='ready'){pending||=Promise.resolve().then(()=>catalog.refresh()).finally(()=>{pending=null;});await pending;}
  if(request.signal?.aborted)throw Object.assign(Error('Ход логирования остановлен до отправки.'),{code:'LOGGING_STOPPED'});
  if(catalog.getState().status!=='ready')throw Object.assign(Error('Каталог моделей ещё недоступен. Сохранённая модель и задание сохранены; повторите продолжение после восстановления доступа.'),{code:'LOGGING_MODELS_UNAVAILABLE'});
  return adapter.run(request);
}};}
module.exports={withReadyLoggingModels};
