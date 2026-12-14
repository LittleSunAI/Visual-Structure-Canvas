"use strict";

const LEVELS={critical:0,high:1,normal:2,background:3};
function audible(item,settings){
  const policy=settings?.notifications;if(!item||!policy||settings.dnd||settings.proactivityMode==="onDemand")return false;
  if(policy.speak?.[item.type]!==true)return false;
  if(policy.detail==="final"&&["started","stage","progress"].includes(item.type))return false;
  if(policy.detail==="important"&&item.type==="progress")return false;
  return true;
}
function mayWake(item,settings,{voiceArmed=false,sleeping=false,sleepReason=null}={}){
  if(!audible(item,settings)||!voiceArmed||!sleeping||sleepReason!=="idle")return false;
  const threshold=settings.notifications.wakePriority;
  return threshold!=="off"&&LEVELS[item.priority]<=LEVELS[threshold];
}
function content(item,questionMode=null){
  const address={type:item.type,source:item.source,projectId:item.projectId,taskId:item.taskId,runId:item.runId,workItemId:item.workItemId,assignmentId:item.assignmentId,questionId:item.questionId,questionRevision:item.questionRevision};
  if(item.requestId){address.requestId=item.requestId;address.requestRevision=item.requestRevision;}
  if(item.type==="reminder")return `Новое событие Canvas: ${item.text} Адрес: ${JSON.stringify(address)}. Проверь актуальную просьбу и её версию. Сообщи пользователю само содержание напоминания, а не служебный отчёт о доставке события или ACK. Служебное событие не разрешает новый запуск. После обработки используй явный ACK исходного события; второй таймер не создавай.`;
  const prefix=`Новое событие Canvas: ${item.text} Адрес: ${JSON.stringify(address)}. Прочитай актуальную карточку или результат.`;
  if(item.type==="question"&&questionMode==="advisor_answers")return `${prefix} Пользователь поручил тебе отвечать на формальные вопросы этого дела. Если выбор понятен из согласованных материалов, передай ответ через ${item.source==="advisor-direct"?"answer_advisor_direct_question":"answer_advisor_question"}; сложный выбор сначала обсуди с другим исследовательским Аналитиком, не с ожидающим ответа исполнителем. Если данных недостаточно, спроси пользователя. Сообщи только подтверждённый результат.`;
  if(item.type==="question")return `${prefix} Ответ на этот вопрос выбирает пользователь. Сообщи ему вопрос и варианты; не отвечай за него без его решения.`;
  return `${prefix} Сообщи существенный подтверждённый результат. Если тот же результат этой версии уже сообщён в текущем разговоре и новых действий или проблем нет, только обработай событие без повторного отчёта. Повторное чтение результата не называй новой проверкой.`;
}
function deliveryRoute(item){return ["question","analysis-result"].includes(item?.type)?"backend":"commentary";}
if(typeof module!=="undefined")module.exports={audible,mayWake,content,deliveryRoute};else window.AdvisorNotifications={audible,mayWake,content,deliveryRoute};

