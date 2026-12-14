'use strict';

const bodies=Object.freeze({
  'source-image':'Для назначенных existing image jobs baseline-* — прежний адресный источник, reference-* — owned варианты замены. Прочитай text/source-image-references.json и text/import-references.json, сопоставь jobId/assignmentId/name с настоящими приложенными pixels. Baseline не является готовой заменой или импортом. ',
  'source-image-review':'Сравни подготовленную замену с требованиями и исходными pixels; source file пока не изменён. Исходники и запись недоступны. ',
  'source-image-editor':'Выбранный owned вариант сохраняется через content_prepare_image для ТОГО ЖЕ existing jobId, не как новый материал и не как текст. ',
  'source-media-baseline':'Для existing audio/video job source-media-references.json содержит host-проверенный прежний baseline hash и bytes. Owned-media-file reference — вариант замены. Сохраняй тот же existing jobId/materialId; baseline не импорт и не результат, замена не становится новым документом. Содержание baseline/replacement не декодировано, проверяется exact назначение готового файла. ',
  'owned-file-review':'Для typed owned-media-file проверь exact jobId/assignmentId/resourceType/hash/byteLength и назначение по поручению. Canvas подтверждает native источник и actual owned bytes, но звук/видео не декодированы и не переданы как model input: не называй их прослушанными/просмотренными. Отсутствие такого просмотра само по себе не ошибка задачи подключения готового файла; явно обязательное качество/codec/содержание остаётся недоступным критерием и требует revise. ',
  'owned-file-editor':'Для assigned owned-media-file connection прочитай exact assignmentId/jobIds/resourceType/hash/byteLength в text/import-references.json. Сохрани подключение готового audio/video через content_prepare_file({jobId,assignmentId,description}); description — только краткое назначение, не расшифровка/содержимое. Canvas сам проверяет frozen native источник и actual bytes; не передавай path/raw binary, не скачивай и не генерируй файл. Codec/содержание/качество/actual display ещё не проверены. При correction replaceHash адресует прежнюю версию. '
});

const native=key=>bodies[key];

function sourceImageMessage(input,role,jobIds=null,get=native){
  const addressed=(input.preparation.jobs||[]).some(job=>job.kind==='existing'&&job.material?.type==='image'&&(!jobIds||jobIds.includes(job.id)));
  if(!addressed)return '';
  return get('source-image')+get(role==='material-reviewer'?'source-image-review':'source-image-editor');
}

function ownedFileMessage(input,role,hasFiles,get=native){
  if(!hasFiles)return '';
  const baseline=(input.preparation.jobs||[]).some(job=>job.kind==='existing'&&['audio','video'].includes(job.material?.type))?get('source-media-baseline'):' ';
  return baseline+get(role==='material-reviewer'?'owned-file-review':'owned-file-editor');
}

module.exports={bodies,sourceImageMessage,ownedFileMessage};
