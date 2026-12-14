"use strict";

function compact(value, limit = 180) {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  return normalized.length <= limit ? normalized : `${normalized.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function redactCommand(value) {
  return String(value || "").replace(/\s+/g, " ").trim()
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)\S+/giu, "$1***")
    .replace(/(https?:\/\/[^\s:@/]+:)[^\s@/]+@/giu, "$1***@");
}

function unwrapCommand(value) {
  const wrapped = value.match(/\bpowershell(?:\.exe)?["']?\s+-Command\s+(.+)$/iu)
    || value.match(/\bcmd(?:\.exe)?["']?\s+\/c\s+(.+)$/iu)
    || value.match(/\b(?:bash|sh)["']?\s+-lc\s+(.+)$/iu);
  return (wrapped?.[1] || value).replace(/^(?:"|')|(?:"|')$/g, "");
}

function safeCommand(value) {
  return compact(unwrapCommand(redactCommand(value)), 140);
}

function commandFlags(command) {
  const value = unwrapCommand(redactCommand(command)).toLowerCase();
  return {
    test: /(?:^|[;&|\s])(?:dotnet\s+test|node\s+--test|npm\s+(?:run\s+)?test|pnpm\s+(?:run\s+)?test|yarn\s+test|pytest|cargo\s+test|go\s+test|mvn\s+test|gradle\w*\s+test)(?:\s|$)/u.test(value),
    build: /(?:^|[;&|\s])(?:dotnet\s+build|npm\s+run\s+build|pnpm\s+(?:run\s+)?build|yarn\s+build|cargo\s+build|go\s+build|mvn\s+package|gradle\w*\s+build)(?:\s|$)/u.test(value),
    read: /(?:^|[;&|\s])(?:get-content|type|cat)(?:\s|$)/u.test(value),
    search: /(?:^|[;&|\s])(?:rg|grep|findstr|select-string|get-childitem)(?:\s|$)/u.test(value),
    git: /(?:^|[;&|\s])git\s+(?:status|diff|show|log)(?:\s|$)/u.test(value)
  };
}

function commandKind(command) {
  const flags = commandFlags(command);
  if (flags.test && flags.build) return "verification";
  if (flags.test) return "test";
  if (flags.build) return "build";
  if (flags.search) return "search";
  if (flags.read) return "read";
  if (flags.git) return "git";
  return "command";
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function firstNumber(value, patterns) {
  for (const pattern of patterns) {
    const match = String(value || "").match(pattern);
    if (match) return Number(match[1]);
  }
  return null;
}

function testCount(output) {
  return firstNumber(output, [
    /(?:^|[,;:]\s*)пройдено\s*[:=]?\s*(\d+)/iu,
    /(?:^|[,;:]\s*)passed\s*[:=]?\s*(\d+)/iu,
    /(?:^|\s)(\d+)\s+passed(?:\s|$)/iu,
    /tests?\s*[:=]?\s*(\d+)\s+(?:passed|successful)/iu
  ]);
}

function failedTestCount(output) {
  return firstNumber(output, [
    /(?:не пройдено|ошибок|с ошибкой)\s*[:=]?\s*(\d+)/iu,
    /(?:failed|failures?)\s*[:=]?\s*(\d+)/iu,
    /(?:^|\s)(\d+)\s+failed(?:\s|$)/iu
  ]);
}

function commandOutcome({commandKind: kind, status, exitCode, output}) {
  const state = String(status || "").toLowerCase();
  const text = String(output || "");
  const lowered = text.toLowerCase();
  const failed = /failed|error/u.test(state) || (exitCode !== null && exitCode !== 0);

  if (/declined|denied/u.test(state)) return "declined";
  if (/interrupted|cancelled|canceled/u.test(state)) return "interrupted";
  if (/timed.?out|timeout/u.test(state) || /timed out|timeout|превышено время|истекло время/iu.test(text)) return "timeout";
  if (!failed) return "success";

  if (/access (?:is )?denied|permission denied|отказано в доступе|недостаточно прав/iu.test(text)) return "access-denied";
  if (/being used by another process|used by another process|занят другим процессом|cannot access the file because it is being used/iu.test(text)) return "file-locked";
  if (kind === "read" && /cannot find path|could not find file|не удается найти путь|файл не найден|no such file or directory/iu.test(text)) return "file-missing";
  if (/command not found|is not recognized as|не является внутренней или внешней командой|не удалось найти команду|no such file or directory/iu.test(text)) return "command-missing";
  if (/regex parse error|invalid regular expression|invalid regex|unrecognized escape|ошибка.*регулярн|некорректн.*регулярн/iu.test(text)) return "invalid-regex";
  if (/syntax is incorrect|filename, directory name, or volume label syntax is incorrect|синтаксическая ошибка в имени файла|invalid path|illegal characters? in path/iu.test(text)) return "invalid-path";
  if (kind === "test" || kind === "verification") {
    if (/no test matches|no tests? (?:were )?found|тесты не найдены|не найдено тестов/iu.test(text)) return "no-tests";
    return "test-failed";
  }
  if (kind === "build") {
    if (/restore failed|failed to restore|не удалось восстановить/iu.test(text)) return "restore-failed";
    if (/sdk.*not found|could not find.*sdk|не найден.*sdk/iu.test(text)) return "sdk-missing";
    return "build-failed";
  }
  if (kind === "search" && exitCode === 1 && !lowered.includes("rg:")) return "no-matches";
  if (kind === "git" && /not a git repository|не является репозиторием git/iu.test(text)) return "not-git-repository";
  return "command-failed";
}

function activityFromItem(item) {
  if (!item || typeof item !== "object" || ["agentMessage", "userMessage", "reasoning"].includes(item.type)) return null;
  if (item.type === "commandExecution") {
    const rawCommand = String(item.command || item.displayCommand || "");
    const kind = commandKind(rawCommand);
    const exitCode = numberOrNull(item.exitCode);
    const output = String(item.aggregatedOutput || "");
    return {
      activityType: "command",
      command: safeCommand(rawCommand),
      commandKind: kind,
      status: item.status || null,
      exitCode,
      durationMs: numberOrNull(item.durationMs),
      outcome: commandOutcome({commandKind: kind, status: item.status, exitCode, output}),
      testCount: testCount(output),
      failedTestCount: failedTestCount(output),
      ...(process.env.VSC_IA_DIAGNOSTICS === "1" ? {diagnosticOutput: output.slice(0, 4_000)} : {})
    };
  }
  if (item.type === "fileChange") {
    const paths = (item.changes || item.files || []).map(change => typeof change === "string" ? change : change?.path).filter(Boolean).slice(0, 50);
    return {activityType: "file-change", paths, status: item.status || null};
  }
  if (item.type === "webSearch") return {activityType: "web-search", query: compact(item.query, 120), status: item.status || null};
  if (item.type === "imageGeneration") return {activityType: "tool", tool: "image_gen.imagegen", itemType: item.type, status: item.status || null};
  if (/tool|call/i.test(String(item.type))) {
    const tool = compact(item.tool || item.name || item.actionName || item.type, 120);
    return {activityType: "tool", tool, itemType: item.type, status: item.status || null, ...(item.success===undefined?{}:{success:item.success})};
  }
  return null;
}

function failed(activity) {
  if (activity?.activityType === "command") return !["success", "no-matches"].includes(effectiveOutcome(activity));
  if (activity?.success === false) return true;
  return /failed|error/i.test(String(activity?.status || ""));
}

function effectiveOutcome(activity) {
  return activity?.outcome || commandOutcome({
    commandKind: activity?.commandKind || "command",
    status: activity?.status,
    exitCode: numberOrNull(activity?.exitCode),
    output: ""
  });
}

function pathSummary(paths, limit = 3) {
  const names = (paths || []).slice(0, limit).map(value => String(value).replace(/\\/g, "/").split("/").at(-1)).filter(Boolean);
  const remaining = Math.max(0, (paths || []).length - names.length);
  return `${names.join(", ")}${remaining ? ` и ещё ${remaining}` : ""}`;
}

function commandTargets(command, limit = 3) {
  const matches = String(command || "").match(/[^\\/'"\s]+\.(?:csproj|tsx|jsx|mjs|cjs|json|ya?ml|toml|java|html|sln|txt|xml|css|md|js|ts|cs|py|rs|go)(?=$|[\s;,&|"'])/giu) || [];
  return [...new Set(matches)].slice(0, limit).join(", ");
}

function fileWord(count) {
  const value = Math.abs(Number(count)) % 100;
  const tail = value % 10;
  if (value > 10 && value < 20) return "файлов";
  if (tail === 1) return "файл";
  if (tail >= 2 && tail <= 4) return "файла";
  return "файлов";
}

function errorText(activity) {
  const count = activity.failedTestCount;
  switch (effectiveOutcome(activity)) {
    case "no-matches": return "Поиск завершён — совпадений не найдено.";
    case "invalid-path": return "Поиск не выполнен: неверно указан путь или маска файла.";
    case "invalid-regex": return "Поиск не выполнен: некорректное регулярное выражение.";
    case "access-denied": return "Операция не выполнена: недостаточно прав доступа.";
    case "file-locked": return "Операция не выполнена: файл занят другим процессом.";
    case "command-missing": return "Операция не выполнена: требуемая команда или файл не найдены.";
    case "file-missing": return "Чтение не выполнено: файл не найден.";
    case "not-git-repository": return "Проверка Git не выполнена: текущая папка не является Git-репозиторием.";
    case "no-tests": return "По указанному фильтру тесты не найдены.";
    case "test-failed": return count === null ? "Тесты обнаружили ошибки." : `Тесты обнаружили ошибки: ${count}.`;
    case "restore-failed": return "Сборка не выполнена: не удалось восстановить зависимости.";
    case "sdk-missing": return "Сборка не выполнена: требуемый SDK не найден.";
    case "build-failed": return "Сборка завершилась с ошибками.";
    case "timeout": return activity.commandKind === "test" || activity.commandKind === "verification" ? "Тесты остановлены по тайм-ауту." : "Операция остановлена по тайм-ауту.";
    case "declined": return "Операция не выполнена: не получено необходимое разрешение.";
    case "interrupted": return "Операция прервана.";
    default: return `Команда не выполнена${activity.exitCode === null ? "" : ` (код ${activity.exitCode})`}.`;
  }
}

function internalTool(tool, itemType) {
  return /^(?:exec|js|shell_command|apply_patch|commandExecution|dynamicToolCall)$/iu.test(String(tool || ""))
    || /^(?:start_implementation|continue_implementation|restart_implementation|complete_step_check|register_output_document)$/iu.test(String(tool || ""))
    || (/dynamicToolCall/iu.test(String(itemType || "")) && !tool);
}

function completedToolCaption(activity) {
  if (activity?.activityType !== 'tool' || internalTool(activity.tool, activity.itemType)) return null;
  return {status:failed(activity)?'failed':'completed',tool:String(activity.tool||'Codex')};
}

function activityTexts(activity, stage) {
  if (!activity) return {conciseText: null, detailedText: null, always: false};
  const completed = stage === "completed";
  if (activity.activityType === "command") {
    const command = activity.command ? `: ${activity.command}` : "";
    const targets = commandTargets(activity.command);
    const outcome = effectiveOutcome(activity);
    if (completed && outcome !== "success") {
      const text = errorText(activity);
      const neutral = outcome === "no-matches";
      return {conciseText: neutral ? null : text, detailedText: text, always: !neutral};
    }
    if (activity.commandKind === "verification") {
      if (!completed) return {conciseText: "Запущены сборка и тесты…", detailedText: "Запущены сборка и тесты проекта…", always: false};
      const count = activity.testCount;
      const text = count === null ? "Сборка и тесты завершены успешно." : `Сборка завершена, тесты пройдены: ${count}.`;
      return {conciseText: text, detailedText: targets ? `${text} Проверено: ${targets}.` : text, always: false};
    }
    if (activity.commandKind === "test") {
      if (!completed) return {conciseText: "Запущены тесты…", detailedText: `Запущены тесты${targets ? `: ${targets}` : ""}…`, always: false};
      const count = activity.testCount;
      const text = count === null ? "Тесты завершены успешно." : `Тесты пройдены: ${count}.`;
      return {conciseText: text, detailedText: targets ? `${text} Проверено: ${targets}.` : text, always: false};
    }
    if (activity.commandKind === "build") {
      const text = completed ? "Сборка завершена успешно." : "Запущена сборка…";
      return {conciseText: text, detailedText: targets ? `${text.replace(/…$/u, "")}: ${targets}${completed ? "." : "…"}` : text, always: false};
    }
    if (activity.commandKind === "read") {
      return {conciseText: null, detailedText: completed ? `Файлы прочитаны${targets ? `: ${targets}` : ""}.` : `Читаю файлы проекта${targets ? `: ${targets}` : ""}…`, always: false};
    }
    if (activity.commandKind === "search") {
      return {conciseText: null, detailedText: completed ? `Поиск по проекту завершён${targets ? `: ${targets}` : ""}.` : `Ищу связанные места в проекте${targets ? `: ${targets}` : ""}…`, always: false};
    }
    if (activity.commandKind === "git") {
      return {conciseText: null, detailedText: completed ? "Проверка изменений Git завершена." : "Проверяю изменения Git…", always: false};
    }
    return {conciseText: null, detailedText: completed ? "Команда завершена." : `Выполняется команда${command}.`, always: false};
  }
  if (activity.activityType === "file-change") {
    if (!completed) return {conciseText: null, detailedText: "Вносятся изменения в код…", always: false};
    if (failed(activity)) return {conciseText: "Изменения кода не применены.", detailedText: "Изменения кода не применены.", always: true};
    const count = activity.paths.length;
    const conciseText = count ? `Код обновлён: ${count} ${fileWord(count)}.` : "Изменения кода применены.";
    const names = pathSummary(activity.paths);
    return {conciseText, detailedText: names ? `${conciseText} ${names}.` : conciseText, always: false};
  }
  if (activity.activityType === "web-search") {
    if (completed && failed(activity)) return {conciseText: "Поиск в интернете не выполнен.", detailedText: "Поиск в интернете не выполнен: сеть или источник недоступны.", always: true};
    return {conciseText: completed ? "Поиск в интернете завершён." : "Ищу информацию в интернете…", detailedText: completed ? "Поиск в интернете завершён." : `Ищу информацию в интернете${activity.query ? `: ${activity.query}` : ""}.`, always: false};
  }
  if (activity.activityType === "tool") {
    const caption = completedToolCaption(activity);
    if (!caption) return {conciseText: null, detailedText: null, always: false};
    if (completed && caption.status === 'failed') return {conciseText: `Инструмент не выполнил операцию: ${caption.tool}.`, detailedText: `Инструмент не выполнил операцию: ${caption.tool}.`, always: true};
    return {conciseText: null, detailedText: completed ? `Инструмент завершён: ${caption.tool}.` : `Запущен инструмент: ${caption.tool}.`, always: false};
  }
  return {conciseText: null, detailedText: null, always: false};
}

module.exports = {activityFromItem, activityTexts, completedToolCaption, commandFlags, commandKind, commandOutcome, errorText, internalTool, safeCommand, testCount};
