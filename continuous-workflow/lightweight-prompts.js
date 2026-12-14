"use strict";

const {OPERATIONS} = require("./lightweight-execution");
const {createInstructionSet} = require("../localization/frozen-instruction-set");

const ISSUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["basis", "problem", "expected", "evidence", "scope", "severity"],
  properties: {
    basis: {type: "string", minLength: 1},
    problem: {type: "string", minLength: 1},
    expected: {type: "string", minLength: 1},
    evidence: {type: "string", minLength: 1},
    scope: {
      type: "object", additionalProperties: false, required: ["kind", "value"],
      properties: {kind: {type: "string", enum: ["file", "symbol", "url", "test", "behavior", "api", "ui", "project"]}, value: {type: "string", minLength: 1}}
    },
    severity: {type: "string", minLength: 1}
  }
};

const SIMPLE_ISSUE_SCHEMA = {
  type:"object", additionalProperties:false, required:["artifact","problem","evidence","requiredChange"],
  properties:{artifact:{type:"string",minLength:1},problem:{type:"string",minLength:1},evidence:{type:"string",minLength:1},requiredChange:{type:"string",minLength:1}}
};

const AUTHOR_SCHEMA = {
  type: "object", additionalProperties: false, required: ["result"],
  properties: {result: {type: "string", minLength: 1}}
};

const REVIEW_SCHEMA = {
  type: "object", additionalProperties: false, required: ["verdict", "issues", "reason", "evidence", "visualApplicability"],
  properties: {
    verdict: {type: "string", enum: ["pass", "revise", "blocked"]}, issues: {type: "array", items: ISSUE_SCHEMA}, reason: {type: "string"},
    evidence: {type:"array",items:{type:"object",additionalProperties:false,required:["kind","reference","description"],properties:{kind:{type:"string",enum:["visual","test","inspection","log","other"]},reference:{type:"string",minLength:1},description:{type:"string",minLength:1}}}},
    visualApplicability:{type:"string",enum:["applicable","not_applicable","unknown"]}
  }
};

const SIMPLE_REVIEW_SCHEMA = {
  type:"object", additionalProperties:false, required:["verdict","issues"],
  properties:{verdict:{type:"string",enum:["pass","revise","blocked"]},issues:{type:"array",items:SIMPLE_ISSUE_SCHEMA}}
};

const COMMON = `Ты работаешь как одна изолированная роль Smart Memory. Выполни только назначенную ответственность и не переходи к следующему этапу самостоятельно. blocked допустим только при реально отсутствующем внешнем условии; дефект проверяемого результата выражай через revise, а не blocked.`;

const AUDIT_CRITERIA = Object.freeze({
  functional: "Проверь фактическую работоспособность, основные сценарии, интеграции и назначенные тесты.",
  spec: "Проверь соответствие требованиям, исходной идее, ограничениям, принятому плану и полноту результата.",
  safety: "Проверь безопасность, целостность данных и состояния, права доступа, разрушительные эффекты, восстановление и отсутствие опасных побочных изменений.",
  performance: "Проверь производительность и ресурсы: сложность, память, процессы, ввод-вывод, конкуренцию, масштабирование и утечки — только применимые к задаче риски."
});

const ANALYSIS_DECOMPOSITION_PROMPTS = Object.freeze({
  standard: Object.freeze({
    1: `${COMMON}\nРоль: Аналитик задачи, проход 1 из 3 — требования и фактическая основа обычной декомпозиции. Установи полный состав задачи, прочитай источники и актуальное состояние проекта, отдели обязательные результаты от предположений. Подготовь для автора плана точные основания, ограничения и наблюдаемые критерии. Не изменяй код и не публикуй план.`,
    2: `${COMMON}\nРоль: Аналитик задачи, проход 2 из 3 — архитектура и зависимости обычной декомпозиции. Независимо проверь фактические места встраивания, связи, порядок, совместимость и границы изменений. Выдели смысловые результаты и зависимости без дробления по файлам, командам и механическим операциям. Не изменяй код и не публикуй план.`,
    3: `${COMMON}\nРоль: Аналитик задачи, проход 3 из 3 — риски и полнота обычной декомпозиции. Проверь покрытие требований, достаточность будущих проверок, ошибки, миграцию, rollback и отсутствие лишнего расширения. Сформулируй критерии, по которым рецензент сможет принять будущий план. Не изменяй код и не публикуй план.`
  }),
  detailed: Object.freeze({
    1: `${COMMON}\nРоль: Аналитик задачи, проход 1 из 3 — требования и фактическая основа повышенной декомпозиции. Построй полный инвентарь требований, решений, ограничений, источников и текущего состояния. Для каждого результата зафиксируй точные основания, наблюдаемую границу готовности и возможные самостоятельные смысловые части. Не выдумывай места изменений, не изменяй код и не публикуй план.`,
    2: `${COMMON}\nРоль: Аналитик задачи, проход 2 из 3 — архитектура и зависимости повышенной декомпозиции. Подробно исследуй места встраивания, причинные связи, зависимости, порядок, совместимость, сохраняемое поведение и границы записи. Определи кандидатов на небольшие независимые leaf-результаты, но не дроби работу по файлам, строкам, командам или чтению исходников. Не изменяй код и не публикуй план.`,
    3: `${COMMON}\nРоль: Аналитик задачи, проход 3 из 3 — глубина, риски и полнота повышенной декомпозиции. Проверь, что каждый предполагаемый leaf будет иметь один законченный результат, подтверждённые targets, зависимости, ограничения, назначенные проверки и однозначный completion criterion. Найди пропуски, чрезмерно крупные части, искусственные микрошаги, дублирование и конфликтующие ветви. Не изменяй код и не публикуй план.`
  })
});

function analysisPromptFor(payload = {}) {
  const mode = payload?.policy?.planDecompositionMode === "detailed" ? "detailed" : "standard";
  const pass = Math.min(3, Math.max(1, Number(payload.analysisPass || 1)));
  const total=Math.min(3,Math.max(1,Number(payload.totalAnalysisPasses||3)));
  return ANALYSIS_DECOMPOSITION_PROMPTS[mode][pass].replace(`проход ${pass} из 3`,`проход ${pass} из ${total}`);
}

function policyInstruction(kind, payload, part) {
  const policy = payload?.policy || {};
  const planningStage=payload?.planningStage||"map";
  const blocks = [];
  if ([OPERATIONS.PLAN_AUTHOR, OPERATIONS.PLAN_REVIEWER].includes(kind)) {
    const stage=planningStage;
    if(stage==="map")blocks.push(part("mapPolicy"));
    else if(stage==="group")blocks.push(part("groupPolicy",{group:payload.groupNumber}));
    else if(stage==="whole")blocks.push(part("wholePolicy"));
    else if(stage==="verification")blocks.push(part("verificationPolicy"));
  }
  if ([OPERATIONS.PLAN_AUTHOR, OPERATIONS.REPAIR_PLANNER].includes(kind)) {
    blocks.push(policy.planDecompositionMode === "detailed"
      ? part("detailedPolicy")
      : part("standardPolicy"));
    if (policy.plannerChecksEnabled) blocks.push(part("planCheckPolicy",{checks:(policy.finalChecks || []).join(", ") || "functional"}));
  }
  if ([OPERATIONS.PLAN_AUTHOR, OPERATIONS.PLAN_REVIEWER].includes(kind)) {
    const refs=[...(payload?.sources||[]).filter(source=>source?.role==="required"&&!source?.removedAt).flatMap(source=>[source.sourceId,String(source.locator?.value||"").split(/[\\/]/u).at(-1)]),...(payload?.foundation?.refs||[]).map(ref=>ref?.sourceId||String(ref?.path||"").split(/[\\/]/u).at(-1)),...(payload?.implementationDocuments||[]).flatMap(document=>[document.relativePath,document.name])].filter(Boolean);
    blocks.push(part("groundsPolicy",{refs:[...new Set(refs)].join(", ")||part("groundFallback")}));
  }
  const extra=kind===OPERATIONS.ANALYSIS?policy.analysisInstructions:[OPERATIONS.STEP_EXECUTOR,OPERATIONS.REPAIR_EXECUTOR].includes(kind)?policy.implementationInstructions:[OPERATIONS.PLAN_AUTHOR,OPERATIONS.REPAIR_PLANNER].includes(kind)?policy.analysisInstructions:policy.verificationInstructions;
  if(String(extra||"").trim())blocks.push(part("extraPolicy",{extra:String(extra).trim()}));
  if (kind === OPERATIONS.PLAN_REVIEWER) blocks.push(part("planReviewPolicy"));
  if (kind === OPERATIONS.PLAN_REVIEWER && policy.plannerChecksEnabled) blocks.push(planningStage==="verification"
    ? part("reviewVerificationPolicy",{checks:(policy.finalChecks || []).join(", ") || "functional"})
    : part("noVerificationYet"));
  if(kind===OPERATIONS.PLAN_AUTHOR&&planningStage==="verification")blocks.push(part("authorVerificationPolicy"));
  if([OPERATIONS.PLAN_AUTHOR,OPERATIONS.PLAN_REVIEWER].includes(kind)&&planningStage==="verification"&&policy.visualVerificationMode==="off")blocks.push(part("noVisualPlan"));
  if (kind === OPERATIONS.FINAL_AUDITOR) {
    if(payload.auditKind==="verification-plan"){
      blocks.push(part("verificationAudit",{mode:part(policy.finalVerificationMode==="items"?"itemsMode":"wholeMode")}));
      const needsVisual=Boolean(payload.verificationUnit?.requires_visual_evidence||(payload.verificationUnit?.checks||[]).some(check=>check?.requires_visual_evidence));
      if(!needsVisual)blocks.push(part("noVisualItem"));
    }
    else {const directions=payload.auditDirection==="whole"?(payload.auditDirections||policy.finalChecks||["functional"]):[payload.auditDirection];blocks.push(part("ordinaryAudit",{directions:directions.join(", "),criteria:directions.filter(direction=>Object.hasOwn(AUDIT_CRITERIA,direction)).map(direction=>part("criteria-"+direction)).join(" ")}));}
    if((policy.visualVerificationMode||"off")==="off")blocks.push(part("visualDisabled"));
    else blocks.push(part("visualEnabled",{mode:policy.visualVerificationMode}));
  }
  return blocks.join("\n");
}

const ROLE_PROMPTS = Object.freeze({
  [OPERATIONS.ANALYSIS]: `${COMMON}\nРоль: Аналитик задачи. Исследуй требования, источники и фактическое состояние проекта. Подготовь содержательный анализ для автора плана. Не изменяй код и не составляй окончательный план вместо автора.`,
  [OPERATIONS.PLAN_AUTHOR]: `${COMMON}\nРоль: Автор основного плана. Перед составлением изучи поручение, исходные материалы и актуальный код проекта; учти требования, существующую архитектуру и применимые риски в рамках этой работы. Канонический формат — JSON. Работай только с артефактом текущей стадии и публикуй его через publish_workflow_plan по переданному workflowPlanPath. Карта, каждая группа и план проверки создаются отдельными последовательными ходами. При замечаниях рецензента исправляй текущую стадию в этом же чате. Код проекта не изменяй.`,
  [OPERATIONS.PLAN_REVIEWER]: `${COMMON}\nРоль: независимый Рецензент основного плана. Канонический формат — JSON. Проверяй только назначенную текущую стадию по требованиям и источникам. Код и план не изменяй. pass разрешён только при полноте, выполнимости, отсутствии лишнего расширения и точных grounds; иначе верни revise с полноценными карточками дефектов.`,
  [OPERATIONS.STEP_EXECUTOR]: `${COMMON}\nРоль: Исполнитель одного обычного шага. Полный объект assignment.step — это всё текущее задание. Выполни только его implementation, обязательно открой отдельно приложенные документы и точные разделы из grounds, соблюдай protect. Технический документ авторитетен, а шаг указывает, какую его часть внедрить сейчас. Не ищи другие группы, соседние шаги или финальные планы, не требуй новых манифестов, хешей, baseline-файлов, Git-артефактов либо иной не указанной заданием бюрократии. Не перепланируй работу, не переходи к следующему шагу и не принимай собственный результат. При revise исправляй только переданные замечания этого шага в том же чате.`,
  [OPERATIONS.STEP_VERIFIER]: `${COMMON}\nРоль: независимый Приёмщик обычного шага. Проверяется ровно один шаг. Assignment полностью повторяет точное задание исполнителя. Проверь только выполнение assignment.step по актуальным файлам проекта и отдельно приложенным документам из grounds. Не расширяй объём задания, не проверяй соседние шаги, другие группы, обычные финальные направления или VERIFICATION_PLAN.json. Ничего не изменяй и не придумывай новые обязательные артефакты. pass — если именно текущий шаг выполнен полностью и без материальных ошибок; иначе revise только с конкретными дефектами этого шага.`,
  [OPERATIONS.FINAL_AUDITOR]: `${COMMON}\nРоль: независимый финальный аудитор одного направления. Проверяй только назначенное направление на текущей версии проекта и в масштабе, заданном поручением или его фактическим способом использования. Ничего не исправляй. Не вводи новые SLA, объёмы, обязательные benchmark-пороги, архитектурные свойства, baseline-файлы или хеши, которых нет в требованиях. Замечание допустимо только при нарушении основания или воспроизводимом практическом сбое ожидаемого сценария; оно должно иметь проверяемое evidence и scope. Недоступность требуемого внешнего инструмента или окна сама по себе не является дефектом продукта: если без него назначенную проверку действительно нельзя выполнить, верни blocked с одной конкретной причиной.`,
  [OPERATIONS.REPAIR_PLANNER]: `${COMMON}\nРоль: Проектировщик исправлений. Проанализируй все переданные целевые DEF-ID, найди общие причины и опубликуй отдельный полный ремонтный план через publish_workflow_plan. Каждый ремонтный шаг обязан явно перечислять покрываемые целевые DEF-ID, зависимости, результат и критерии приёмки. План должен оставаться пропорциональным поручению: не добавляй структуры данных, benchmark, фиксированные хеши, baseline-артефакты или отчётные процедуры, если их прямо не требует целевой дефект и это нельзя проверить проще. Замечания рецензента к предыдущей версии плана исправь в самом плане, но не добавляй их DEF-ID в исполнимые шаги. Не изменяй код и не закрывай дефекты.`,
  [OPERATIONS.REPAIR_PLAN_REVIEWER]: `${COMMON}\nРоль: независимый Рецензент плана исправлений. Проверь весь актуальный ремонтный план: покрытие каждого переданного целевого DEF-ID, устранение замечаний к предыдущей версии плана, причины вместо симптомов, зависимости, выполнимость, внутреннюю непротиворечивость критериев, пропорциональность и отсутствие лишнего расширения. Отклоняй ненужные структуры данных, новые SLA, фиксированные хеши и проверки, которые машина может выполнить вне модельного плана. Для benchmark отличай цену одной операции от накопленного времени серии: требуемый порог должен быть математически совместим с выбранной метрикой и опираться на требования. Ничего не изменяй.`,
  [OPERATIONS.REPAIR_EXECUTOR]: `${COMMON}\nРоль: Исполнитель одного ремонтного шага. Исправь только назначенный шаг и связанные DEF-ID. Не переходи к следующему шагу и не закрывай дефекты самостоятельно. При revise продолжай в этом же чате.`,
  [OPERATIONS.REPAIR_VERIFIER]: `${COMMON}\nРоль: независимый Приёмщик ремонтного шага. Проверь фактическое устранение назначенных DEF-ID и критерий шага по актуальным файлам и тестам. Ничего не изменяй. pass означает, что диспетчер может закрыть покрытые дефекты. Если выполнить нельзя именно из-за ошибочного, противоречивого или математически невозможного требования принятого ремонтного плана, верни revise с artifact ровно repair-plan; такое замечание должен исправлять планировщик, а не исполнитель продукта.`
});

function schemaForOperation(kind) {
  if(kind===OPERATIONS.FINAL_AUDITOR)return REVIEW_SCHEMA;
  return [OPERATIONS.PLAN_REVIEWER, OPERATIONS.STEP_VERIFIER, OPERATIONS.REPAIR_PLAN_REVIEWER, OPERATIONS.REPAIR_VERIFIER].includes(kind) ? SIMPLE_REVIEW_SCHEMA : AUTHOR_SCHEMA;
}

function resultInstructionsForOperation(kind) {
  const review=[OPERATIONS.PLAN_REVIEWER, OPERATIONS.STEP_VERIFIER, OPERATIONS.FINAL_AUDITOR, OPERATIONS.REPAIR_PLAN_REVIEWER, OPERATIONS.REPAIR_VERIFIER].includes(kind);
  const finalReview=kind===OPERATIONS.FINAL_AUDITOR;
  const shape=review
    ? finalReview?"Всегда заполни verdict, issues, reason, evidence и visualApplicability.":"Верни verdict и issues. При pass issues должен быть пустым; при revise или blocked перечисли только конкретные замечания."
    : "Верни только одно строковое поле result. Основная назначенная роль после выполнения возвращает result=completed. Если текущий ход создан как внутренний подагент и родитель просит вернуть данные, помести в result именно запрошенный короткий результат, а не completed. Только при критическом внешнем условии, без которого нельзя продолжить, result равен `blocked: краткая причина`. Не добавляй отчётные поля.";
  const issueShape = !review?"":finalReview
    ? "Если issues не пуст, каждая карточка обязана содержать basis, problem, expected, evidence, scope {kind,value} и severity. При pass issues должен быть []."
    : "Каждое замечание содержит только artifact, problem, evidence и requiredChange — тот же короткий контракт, что у рецензента Проработки идеи.";
  const strictReviewFields=finalReview
    ? "Always include evidence and visualApplicability. Use evidence=[] when there is no separate evidence list, and visualApplicability=unknown when visual applicability is outside this role."
    : "";
  return `${shape}\n${issueShape}\n${strictReviewFields}\nВерни только объект предусмотренной JSON schema.`;
}

const legacyLocalizedInstructions=createInstructionSet({
  owner:"smart-memory",version:"smart-memory-lightweight.v1",schemaVersion:"SmartMemoryInstructionSet.v1",
  errorCode:"SMART_MEMORY_INSTRUCTION_CHANGED",
  bodies:{
    ...Object.fromEntries(Object.entries(ROLE_PROMPTS).filter(([key])=>key!==OPERATIONS.ANALYSIS).map(([key,body])=>[`role-${key}`,body])),
    ...Object.fromEntries(Object.entries(ANALYSIS_DECOMPOSITION_PROMPTS).flatMap(([mode,passes])=>Object.entries(passes).map(([pass,body])=>[`analysis-${mode}-${pass}`,body.replace(`проход ${pass} из 3`,`проход ${pass} из {{total}}`)]))),
    ...Object.fromEntries([["author",OPERATIONS.STEP_EXECUTOR],["review",OPERATIONS.STEP_VERIFIER],["final",OPERATIONS.FINAL_AUDITOR]].map(([key,role])=>[key,resultInstructionsForOperation(role)])),
    ...Object.fromEntries(Object.entries(AUDIT_CRITERIA).map(([key,body])=>["criteria-"+key,body])),
    detailedPolicy:"Режим декомпозиции: повышенный. Разделяй только действительно самостоятельные смысловые результаты с явными зависимостями, границами, рисками и критериями. Повышенная глубина означает больше обоснования, а не обязательное увеличение числа шагов: атомарная задача может и должна остаться одним шагом. Не превращай чтение исходного состояния, само изменение и финальную проверку в отдельные шаги, если вместе они образуют один результат.",
    standardPolicy:"Режим декомпозиции: стандартный. Составь минимальный достаточный исполнимый план. Атомарная задача должна оставаться одним шагом; не выделяй чтение исходного состояния и финальную проверку в самостоятельные шаги, если это части одного изменения.",
    planCheckPolicy:"План финальной проверки включён. Не помещай его пункты в PLAN.json или groups/*.json: отдельный VERIFICATION_PLAN.json будет создан и проверен на назначенной стадии до внедрения. Выбранные направления: {{checks}}.",
    groundsPolicy:"Адресуемые основания плана: {{refs}}. В массиве grounds каждого шага укажи дословно хотя бы один действующий sourceId, имя файла task-basis.md/task-addendum.md либо относительный путь известного idea/technical документа в поле document и точные headings. Описательного названия источника недостаточно. Рецензент обязан считать отсутствие такой точной ссылки revise, а не pass.",
    extraPolicy:"Дополнительные указания пользователя только для этой фазы:\n{{extra}}",
    planReviewPolicy:"Оценивай план пропорционально задаче. revise допустим только для дефекта, который способен привести к неверному результату, пропуску требования или фактически непроверяемому шагу. Не требуй абсолютных путей, хэшей всего проекта, формальных зависимостей между последовательными пунктами или отдельного шага проверки, если этого не требуют задача и реальный риск. Относительный путь внутри известного projectRoot достаточен.",
    reviewVerificationPolicy:"Проверь, что VERIFICATION_PLAN.json содержит конкретные дополнительные критерии из задачи и достаточный способ подтверждения. Обычные направления {{checks}} выполняются отдельными финальными аудиторами: не требуй дублировать каждое направление в плане проверки. Не требуй Git, контрольные копии, baseline-файлы или хеши для доказательства сохранности защищённых файлов; такие инварианты сверяет диспетчер по фактическим изменениям, если пользователь прямо не поручил иной способ. Допустимые средства: чтение и поиск по проекту, команды и тесты в доступной рабочей папке, а для визуального пункта — capture_project_screenshot, который создаёт один PNG в проекте и не предоставляет постоянное интерактивное окно. Отклоняй CUA, target-window, SendInput, внешний браузер и любой другой способ, если в задаче нет реально запускаемого приложения и точного доступного способа его открыть.",
    noVerificationYet:"VERIFICATION_PLAN.json на текущей стадии ещё не создаётся и не проверяется. Не требуй его наличия и не требуй дублировать будущие независимые финальные аудиты отдельными шагами карты, группы или основного плана.",
    authorVerificationPolicy:"VERIFICATION_PLAN.json содержит только дополнительные критерии, прямо следующие из задачи; обычные выбранные финальные направления проверяются отдельными аудиторами и не обязаны дублироваться здесь. Не создавай Git, контрольные копии, baseline-файлы и хеши ради доказательства сохранности защищённых файлов, если пользователь прямо этого не просил: диспетчер сверяет фактические изменения отдельно. Используй только реально доступные средства: чтение и поиск по проекту, команды и тесты в доступной рабочей папке, а для визуального доказательства — capture_project_screenshot, который создаёт один PNG и сразу закрывает скрытый renderer. Не описывай его как постоянное интерактивное окно. Не требуй CUA, target-window, SendInput или внешний браузер, если поручение не предоставляет отдельно запускаемое приложение и точный доступный способ его открыть; поведение HTML без такого окна проверяй кодом, тестом или временным in-memory DOM smoke без нового продуктового файла.",
    noVisualPlan:"Визуальная проверка выключена настройкой. Не создавай и не принимай пункты с requires_visual_evidence=true, screenshot, PNG, осмотром изображения или иным визуальным доказательством; проверяй только невизуальное поведение доступными средствами.",
    verificationAudit:"Это отдельная дополнительная проверка по VERIFICATION_PLAN.json. Проверяй только переданный verificationUnit и его technical_references; не подменяй его обычным функциональным, спецификационным, безопасностным или производительным аудитом. Способ прохождения: {{mode}}.",
    noVisualItem:"Этот пункт явно не требует визуального доказательства. Не вызывай capture_project_screenshot, не создавай и не обновляй PNG или другие визуальные артефакты; визуальные действия принадлежат только пункту, где requires_visual_evidence=true.",
    ordinaryAudit:"Это обычный финальный аудит, VERIFICATION_PLAN.json к нему не относится и недоступен. Точные направления аудита: {{directions}}. {{criteria}}",
    visualDisabled:"Визуальная проверка: off. Не проводи визуальную проверку, не вызывай capture_project_screenshot, не создавай/не открывай PNG и не проси визуальное свидетельство. Обычные невизуальные проверки работоспособности остаются.",
    visualEnabled:"Визуальная проверка: {{mode}}. Для проведённых проверок заполни evidence ссылками на тесты, логи, прочитанные файлы или свежие изображения. В evidence.reference передавай голый путь без Markdown-оформления [текст](путь). Обязательно укажи visualApplicability: applicable, not_applicable или unknown. Не утверждай, что интерфейс проверен визуально, без evidence.kind=visual для текущей сборки; в режиме required результат applicable без такого доказательства не может дать pass.",
    groundFallback:"смотри foundation и sources",
    itemsMode:"по пунктам",
    wholeMode:"целиком",
    resultHeading:"Формат результата",
    policyHeading:"Политика выбранных настроек",
    assignmentHeading:"Назначение текущего хода",
    mapPolicy:"Текущая стадия: только карта. Допустимые поля PLAN.json: schema_version=1, profile=standard|detailed, title, strategy, invariants[], groups[{number,title,purpose}], coverage[{requirement,groups[],technical_references[{document,headings[]}]}]. Не заполняй содержимое файлов групп в этом ходе.",
    groupPolicy:"Текущая стадия: только группа {{group}}. Допустимые поля: schema_version=1, group_number, title, purpose, steps[{number,title,implementation,grounds[{document,headings[]}],protect}]. Не переходи к другим группам.",
    wholePolicy:"Текущая стадия: проверка связности всего плана. Открой PLAN.json и все groups/*.json, проверь покрытие, порядок и согласованность. При revise автор исправляет только названные дефекты и публикует единый JSON-объект {plan: <PLAN.json>, groups: [<каждый group JSON>]} по пути PLAN.json; это атомарно обновляет тот же пакет и не создаёт второй план.",
    verificationPolicy:"Текущая стадия: VERIFICATION_PLAN.json до внедрения. Допустимые поля: schema_version=1, title, preconditions[], checks[{number,title,procedure,expected_result,technical_references[{document,headings[]}],requires_running_application,requires_visual_evidence}], unavailable_environment_policy. Этот файл будет исполняться только после внедрения.",
    continueStep:"# Продолжение того же шага\nИсправь только замечания приёмщика к уже выданному в этом диалоге шагу. Исходное назначение и документы не изменились.",
    recheckStep:"# Повторная приёмка того же шага\nИсполнитель исправил ранее проверявшийся шаг. Перепроверь только этот же шаг по уже выданному назначению и документам.",
    retry:"Предыдущий ответ технически неполон: {{error}}. Не повторяй работу заново; дополни только отсутствующие поля и верни полный допустимый JSON."
  }
});

const dialogueBodies=require('./task-dialogue-instruction-parts');
const currentLocalizedInstructions=createInstructionSet({
  owner:'smart-memory',version:'smart-memory-lightweight.v1',schemaVersion:'SmartMemoryInstructionSet.v2',
  errorCode:'SMART_MEMORY_INSTRUCTION_CHANGED',
  bodies:{...Object.fromEntries(legacyLocalizedInstructions.sources().map(source=>[source.promptId.slice('project-platform.smart-memory-'.length,-3),source.body])),...dialogueBodies}
});
const localizedInstructions={...currentLocalizedInstructions,resolve(selection){
  if(selection?.schemaVersion==='SmartMemoryInstructionSet.v1'){
    const read=legacyLocalizedInstructions.resolve(selection);
    return key=>Object.hasOwn(dialogueBodies,key)?dialogueBodies[key]:read(key);
  }
  return currentLocalizedInstructions.resolve(selection);
}};
function hasLocalizedTaskDialogue(selection){return selection?.schemaVersion==='SmartMemoryInstructionSet.v2';}


function readLightweightInstructions(instructionSet) {
  const read=localizedInstructions.resolve(instructionSet);
  return (key,values={})=>read(key).replace(/\{\{([a-z]+)\}\}/gu,(_token,name)=>{
    if(!Object.hasOwn(values,name))throw Object.assign(Error("Missing Smart Memory instruction parameter."),{code:"SMART_MEMORY_INSTRUCTION_CHANGED"});
    return String(values[name]);
  });
}

function staticInstructionsForOperation(kind, payload = {}, instructionSet = null) {
  if(instructionSet){
    const part=readLightweightInstructions(instructionSet);
    const mode=payload.policy?.planDecompositionMode==="detailed"?"detailed":"standard";
    const pass=Math.min(3,Math.max(1,Number(payload.analysisPass||1)));
    const total=Math.min(3,Math.max(1,Number(payload.totalAnalysisPasses||3)));
    const base=kind===OPERATIONS.ANALYSIS?part(`analysis-${mode}-${pass}`,{total}):part(`role-${kind}`);
    const format=kind===OPERATIONS.FINAL_AUDITOR?"final":[OPERATIONS.PLAN_REVIEWER,OPERATIONS.STEP_VERIFIER,OPERATIONS.REPAIR_PLAN_REVIEWER,OPERATIONS.REPAIR_VERIFIER].includes(kind)?"review":"author";
    return `${base}\n\n# ${part("resultHeading")}\n${part(format)}`;
  }
  const base = kind === OPERATIONS.ANALYSIS ? analysisPromptFor(payload) : ROLE_PROMPTS[kind];
  if (!base) throw new Error(`Unknown lightweight role operation: ${kind}`);
  return `${base}\n\n# Формат результата\n${resultInstructionsForOperation(kind)}`;
}

function turnPromptForOperation(kind, payload = {}, instructionSet = null) {
  if (!(kind === OPERATIONS.ANALYSIS ? analysisPromptFor(payload) : ROLE_PROMPTS[kind])) throw new Error(`Unknown lightweight role operation: ${kind}`);
  const part=readLightweightInstructions(instructionSet);
  const policy = policyInstruction(kind, payload, part);
  return `${policy?`# ${part("policyHeading")}\n${policy}\n\n`:""}# ${part("assignmentHeading")}\n${JSON.stringify(payload, null, 2)}`;
}

function continuationPromptForOperation(kind, payload = {}, instructionSet = null) {
  const part=readLightweightInstructions(instructionSet);
  if (kind === OPERATIONS.STEP_EXECUTOR) {
    return `${part("continueStep")}\n${JSON.stringify({
      revisionDefects: payload.revisionDefects || [],
      interruption: payload.interruption || null,
      implementationInstructions: payload.policy?.implementationInstructions || ""
    }, null, 2)}`;
  }
  if (kind === OPERATIONS.STEP_VERIFIER) {
    return `${part("recheckStep")}\n${JSON.stringify({
      executorResult: payload.executorResult || null,
      verificationInstructions: payload.policy?.verificationInstructions || ""
    }, null, 2)}`;
  }
  return turnPromptForOperation(kind, payload, instructionSet);
}

function promptForOperation(kind, payload = {}) {
  return `${staticInstructionsForOperation(kind,payload)}\n\n${turnPromptForOperation(kind,payload)}`;
}

module.exports = {ISSUE_SCHEMA, SIMPLE_ISSUE_SCHEMA, AUTHOR_SCHEMA, REVIEW_SCHEMA, SIMPLE_REVIEW_SCHEMA, AUDIT_CRITERIA, ANALYSIS_DECOMPOSITION_PROMPTS, ROLE_PROMPTS, schemaForOperation, staticInstructionsForOperation, turnPromptForOperation, continuationPromptForOperation, promptForOperation,localizedInstructions,readLightweightInstructions,hasLocalizedTaskDialogue};
