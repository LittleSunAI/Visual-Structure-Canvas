# Verification policy history

`history.jsonl` создаётся автоматически командами `/assign-levels` и
`/task-level`.

Каждая строка содержит одно прозрачное изменение проектной политики или
индивидуального уровня TASK.

`last-assignment.json` содержит полный результат последней массовой
расстановки уровней. В чат по умолчанию выводится только компактная сводка.

Файлы истории не редактируются пользователем вручную.

## Lifecycle isolation

Verification level и Model Execution profile сохраняются при cleanup/reset.
Evidence считается current только при совпадении session, generation и task
incarnation. Product restore требует отдельного verified baseline plan и не
следует автоматически из cleanup.
