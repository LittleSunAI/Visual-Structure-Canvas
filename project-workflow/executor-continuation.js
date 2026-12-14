"use strict";

// Current assignment's first resumed message stays in its existing executor chat.
// Other runs and roles keep the ordinary short continuation.
const TARGET_RUN_ID="run-a3fc3cdca27696c863c13d60ac05efb4d76e20e8";
const TARGET_TEXT="Продолжай в том же чате обновление полотна капсул из кода с уже достигнутого места. Используй сделанное как основу и доведи оставшиеся части до работающего сценария в Canvas: запуск, получение результата и отображение на полотне. Не начинай готовые части заново и не повторяй общий набор проверок после каждой локальной правки. Проверяй по ходу то, что помогает закончить текущую часть работы. Когда реализация готова, проверь результат по переданному техпроекту и исправь найденные ошибки. Если ты уже проверяешь готовый результат, продолжай эту проверку с текущего места.";

function continuationTextFor({runId,role,defaultText="Продолжай."}) {
  return runId===TARGET_RUN_ID&&role==="executor"?TARGET_TEXT:defaultText;
}

module.exports={continuationTextFor};
