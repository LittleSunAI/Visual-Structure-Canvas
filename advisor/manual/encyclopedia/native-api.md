# Native маршруты программы

Это **не** список dynamic tools модели. Каналы существуют между UI и backend; точный context/target/command/CAS проверяет владелец. Методы overview/read могут иметь bootstrap/recovery, поэтому для пассивного наблюдения требуются подтверждённые readonly providers.

## ipc/codex.js

- `codex:get-status`
- `codex:test-connection`
- `codex:start-login`
- `codex:stop`
- `codex:get-chat-state`
- `codex:get-outgoing-workspace`
- `codex:get-library-state`
- `codex:get-library-preview`
- `codex:clear-chat-library`
- `codex:set-library-retention`
- `codex:create-outgoing-workspace`
- `codex:open-outgoing-workspace`
- `codex:get-transfer-preview`
- `codex:get-captured-transfer`
- `codex:create-transfer-bundle`
- `codex:get-advisor-transfer-target`
- `codex:get-advisor-transfer-receipt`
- `codex:add-advisor-transfer`
- `codex:reset-rate-limit`
- `codex:send-chat-message`
- `codex:queue-chat-message`
- `codex:release-queued-message`
- `codex:cancel-queued-submission`
- `codex:steer-queued-message`
- `codex:remove-queued-message`
- `codex:remove-active-canvas-context`
- `codex:clear-active-canvas-context`
- `codex:clear-added-context`
- `codex:begin-queued-message-edit`
- `codex:save-queued-message-edit`
- `codex:cancel-queued-message-edit`
- `codex:ordinary-dispatcher-overview`
- `codex:update-queued-message`
- `codex:remove-queued-attachment`
- `codex:stage-queued-attachments`
- `codex:choose-queued-attachments`
- `codex:resume-chat-queue`
- `codex:steer-chat-message`
- `codex:stop-chat-turn`
- `codex:operation-action`
- `codex:load-models`
- `codex:update-settings`
- `codex:choose-attachments`
- `codex:stage-attachments`
- `codex:list-implementation-documents`
- `codex:attach-implementation-documents`
- `codex:clipboard-image`
- `codex:remove-attachment`
- `codex:clear-attachments`
- `codex:decide-approval`
- `codex:new-chat`
- `codex:list-chats`
- `codex:open-chat`
- `codex:rename-chat`
- `codex:archive-chat`
- `codex:unarchive-chat`
- `codex:delete-chat`
- `codex:rename-thread`
- `codex:archive-thread`
- `codex:delete-thread`
- `codex:restore-chat`
- `codex:restore-ordinary-chat`

## ipc/idea-architect.js

- `idea-architect:list`
- `idea-architect:execution-context`
- `idea-architect:execution-command`
- `idea-architect:catalog`
- `idea-architect:related-groups`
- `idea-architect:create`
- `idea-architect:view`
- `idea-architect:open-workspace`
- `idea-architect:open-stage`
- `idea-architect:document-revision`
- `idea-architect:close`
- `idea-architect:compact-stage-context`
- `idea-architect:send`
- `idea-architect:message-status`
- `idea-architect:check-stage`
- `idea-architect:create-technical`
- `idea-architect:continue-phase-operation`
- `idea-architect:cancel-phase-operation`
- `idea-architect:restart-phase-operation`
- `idea-architect:create-plan`
- `idea-architect:continue-plan`
- `idea-architect:plan-control`
- `idea-architect:plan-view`
- `idea-architect:plan-progress`
- `idea-architect:plan-conversation`
- `idea-architect:open-ordinary-chat`
- `idea-architect:open-implementation-chat`
- `idea-architect:stop-phase-operation`
- `idea-architect:select-technical`
- `idea-architect:sync-subject`
- `idea-architect:update-view`
- `idea-architect:update-settings`
- `idea-architect:archive`
- `idea-architect:update-foundation`
- `idea-architect:choose-foundation-materials`
- `idea-architect:add-foundation-materials`
- `idea-architect:remove-foundation-material`
- `idea-architect:foundation-thumbnail`
- `idea-architect:launch-foundation`
- `idea-architect:stop-foundation-launch`

## ipc/ui-design.js

- `ui-design:overview`
- `ui-design:execution-context`
- `ui-design:execution-command`
- `ui-design:create`
- `ui-design:detail`
- `ui-design:command`
- `ui-design:material`
- `ui-design:working-preview`
- `ui-design:open-working-preview`
- `ui-design:close-working-preview`
- `ui-design:import`
- `ui-design:export-task`
- `ui-design:import-task`

## ipc/project-checks.js

- `project-checks:overview`
- `project-checks:execution-context`
- `project-checks:execution-command`
- `project-checks:session`
- `project-checks:create`
- `project-checks:command`

## ipc/project-autotests.js

- `project-autotests:overview`
- `project-autotests:execution-context`
- `project-autotests:execution-command`
- `project-autotests:refresh`
- `project-autotests:run`
- `project-autotests:run-state`
- `project-autotests:conversation`
- `project-autotests:control`
- `project-autotests:update-settings`
- `project-autotests:advisor-message`
- `project-autotests:choose-attachments`
- `project-autotests:remove-attachment`

## ipc/experimental-testing.js

- `experimental-testing:overview`
- `experimental-testing:execution-context`
- `experimental-testing:execution-command`
- `experimental-testing:preferences`
- `experimental-testing:save-preferences`
- `experimental-testing:task`
- `experimental-testing:`
- `experimental-testing:run`
- `experimental-testing:materials`
- `experimental-testing:mutate`
- `experimental-testing:execute`
- `experimental-testing:control`

## ipc/project-cleanup.js

- `project-cleanup:overview`
- `project-cleanup:execution-context`
- `project-cleanup:execution-command`
- `project-cleanup:preferences`
- `project-cleanup:save-preferences`
- `project-cleanup:session`
- `project-cleanup:conversations`
- `project-cleanup:conversation`
- `project-cleanup:history`
- `project-cleanup:create`
- `project-cleanup:command`

## ipc/project-logging.js

- `project-logging:overview`
- `project-logging:execution-context`
- `project-logging:execution-command`
- `project-logging:preferences`
- `project-logging:save-preferences`
- `project-logging:operation`
- `project-logging:conversations`
- `project-logging:conversation`
- `project-logging:history`
- `project-logging:source`
- `project-logging:catalog`
- `project-logging:repair-bindings`
- `project-logging:reconcile`
- `project-logging:start`
- `project-logging:control`
- `project-logging:update-profile`
- `project-logging:remove`
- `project-logging:events`
- `project-logging:advisor-message`

## ipc/project-content.js

- `project-content:execution-context`
- `project-content:execution-command`
- `project-content:read`
- `project-content:save`
- `project-content:command`
- `project-content:control`

## ipc/code-map.js

- `code-map:status`
- `code-map:prepare`
- `code-map:load`
- `code-map:project-tree`
- `code-map:load-descriptions`
- `code-map:save-descriptions`
- `code-map:reconcile-descriptions`
- `code-map:save-layout`
- `code-map:scan`
- `code-map:symbol-source`
- `code-map:read-source-file`
- `code-map:read-project-file`
- `code-map:create-project-item`
- `code-map:move-project-item`
- `code-map:move-project-file`
- `code-map:save-text-file`
- `code-map:save-text-draft`
- `code-map:save-source-file`
- `code-map:save-source-draft`
- `code-map:rescan-source-file`
- `code-map:run-export`
- `code-map:request-trash-project-item`

## ipc/implementation-map.js

Каналы формируются обвязкой; типы запросов читать в указанном исходнике.

## ipc/authored-implementation-map.js

- `implementation-map:v2:get-state`
- `implementation-map:v2:set-settings`
- `implementation-map:v2:start`
- `implementation-map:v2:resume`
- `implementation-map:v2:pause`
- `implementation-map:v2:cancel`
- `implementation-map:v2:conversation`

## ipc/voice.js

- `voice:get-state`
- `voice:save-settings`
- `voice:test-key`
- `voice:openrouter-models`
- `voice:model-download`
- `voice:model-cancel`
- `voice:model-remove`
- `voice:model-verify`
- `voice:transcribe`
- `voice:cancel`

## ipc/advisor.js

- `advisor:get-state`
- `advisor:read-questions`
- `advisor:answer-inbox-question`
- `advisor:claim-live-notification`
- `advisor:finish-live-notification`
- `advisor:retry-live-notification`
- `advisor:mark-activity-delivered`
- `advisor:send-text`
- `advisor:enqueue-message`
- `advisor:queue-control`
- `advisor:read-role-chat`
- `advisor:send-role-message`
- `advisor:new-analysis`
- `advisor:attach-materials`
- `advisor:list-materials`
- `advisor:new-conversation`
- `advisor:read-conversation-archive`
- `advisor:start-realtime`
- `advisor:append-realtime-text`
- `advisor:stop-realtime`
- `advisor:start-live`
- `advisor:live-event`
- `advisor:abandon-live`
- `advisor:wake-start`
- `advisor:wake-mode`
- `advisor:wake-stop`
- `advisor:stop`
- `advisor:set-profile`
- `advisor:set-behavior`
- `advisor:list-analyst-models`
- `advisor:mutate-document`
- `advisor:save-record`
- `advisor:archive-record`
- `advisor:list-attached-scopes`
- `advisor:attach-project`
- `advisor:attach-folder`
- `advisor:detach-scope`
- `advisor:overview`
- `advisor:run-project-action`
- `advisor:stop-action`
- `advisor:preview-full-reset`
- `advisor:confirm-full-reset`
- `advisor:set-history-retention`
- `advisor:export-timeline`

## main.js — адресные регистрации карты/Центра

- `code-map:description-job-status`
- `code-map:description-job-start`
- `code-map:description-job-pause`
- `code-map:description-job-stop`
- `global-control-center:open`
- `global-control-center:overview`
- `global-control-center:set-scope`
- `global-control-center:detail`
- `global-control-center:page`
- `global-control-center:section`
- `global-control-center:command`
- `global-control-center:navigate`
- `global-control-center:close`
- `project-center:catalog`
- `project-center:startup-ready`
- `project-center:open-session`
- `project-center:close-session`
- `project-center:overview`
- `project-center:execution-context`
- `project-center:execution-control`
- `project-center:trash`
- `project-center:detail`
- `project-center:read-chat-material`
- `project-center:journal-page`
- `project-center:journal-file`
- `project-center:section`
- `project-center:settings`
- `project-center:prompts`
- `project-center:save-prompt`
- `project-center:preview-prompt-bundle`
- `project-center:save-prompt-bundle`
- `project-center:send-message`
- `project-center:stop-reply`
- `project-center:save-settings`
- `project-center:create-task-draft`
- `project-center:add-chat-transfer`
- `project-center:get-chat-transfer-receipt`
- `project-center:patch-settings`
- `project-center:save-document`
- `project-center:open-map`
- `project-center:open-workspace`
- `project-center:command`

