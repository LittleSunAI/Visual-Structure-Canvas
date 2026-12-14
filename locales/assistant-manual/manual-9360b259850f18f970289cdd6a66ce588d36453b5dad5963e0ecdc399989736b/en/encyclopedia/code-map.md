# Code Map and Project Files

`tool_id: code-map`

## Purpose and selection

Code structure, files/symbols/relationships, navigation, and specific file actions. It is not a map of requirement implementation and does not prove functional readiness.

## Scan and view settings

scan config: include initially ["**/*"], exclude service roots (.git,node_modules,releases,dist,build,out,capsules/code-map and both memory/management folders), languages[], watch=true, debounceMs500. These are scan settings, not a whitelist for arbitrary reading or changes. The owner checks the actual source path.

layout.codeMap: edgeMode structure/selected/all; projection structure/folders; mode graph/files; expansionPolicy single-per-level/multiple; significanceFilter primary/supporting/all; colorMode role/kind/file/none; codeView structure/file/calls/dependencies/impact/cycles; focusPath/fileFocusPath/callPath; callDirection outgoing/incoming/both; dependencyScope files/folders/modules; dependencyHistory; representationViewports for six views, zoom.2–2. Additional codeMap settings: expandedIds/expandedByDepth/selectedId, focusTailCollapsed/fileFocusTailCollapsed/dependencyFocus. fileExplorer: expandedDirectories/selectedFile/search. folderProjection: rootMode project/folder, rootPath/selectedPath, display all/folders/code/document/image/media/other/key-files, grouping auto/none, columns auto or 1–8, expandedGroups/viewports/nodes/containers/areas. Containers/areas preserve geometry and columns; editor.activeFile/detailsWidth250–1600/detailsCollapsed; rightPanel.activeTab project/details/relations/run. Positions nodes.x/y/pinned, groups, and canvas zoom/panX/panY are views, not analysis results. Automatic descriptions use separate native jobs and a configured model through the owner; they must not be treated as mechanical scanning.

## Actions and accessibility

**Assistant access:** reading and permitted control are through read_canvas_control/detail and control_canvas_execution. Check availability, conditions, and individual responses against the current descriptor or issued command; do not call the native methods below as a workaround. See [command accessibility](common.md#command-availability-and-control).

Native code-map IPC: status/prepare/load and map/description/file actions; scan config is owned by the service, and not every field has a separate UI command. prepare invokes ensure and is not passive reading; symbol-source/read-source-file/read-project-file; create-project-item, move-project-item/file, save-text/source-file/draft, rescan-source-file, run-export, and request-trash-project-item. Writing, moving, and trashing each require their own permission and native guards; a read-only map does not grant editor rights. The root and service capsules are not deletion targets. Exact registered channels are listed in the [native catalog](native-api.md).

## Results, events, and response

When a map update event arrives, check generation/scope/coverage/errors and the source fingerprint. A missing parser, unsupported file, or partial result does not mean there is no code. Completion of a description job does not prove the map is complete. After an edit, check its effect and drift; do not assume the map is current based on an old cache.

## Example

“Show the calculator's dependencies” → current map for the relevant project/representation → targeted navigation; without running Implementation and without writing to source files.
Mechanical source analysis supports JS/JSX/MJS/CJS, TS/TSX/MTS/CTS, C#, and Python when a parser is available; max source file5MiB, preview25MiB. A file's presence in the project tree does not guarantee parser coverage. Export/preview/rename are not new model features.

Separate model-based description from main: description-job-start/status/pause/stop; options.mode project/code, scope.kind project/folder/file with path, includeChanged, modelId/reasoningEffort from the saved catalog, and approvalId/confirmed under native safety controls. On completion, check failed/skipped/skippedChanged/local/coverage, not only status completed.

scan-config is returned by the service as a saved/default document. No separate applying consumer for include/exclude/languages/watch/debounceMs was found in the reviewed code-map service/UI: the actual scan uses hard-coded safe directories/extensions/limits. Do not promise that a watcher will start or that changing these fields will change coverage.

## Targeted response to events

Apply the [general event rules](common.md#general-response-to-events); the following are specific to this source. The situations below do not guarantee a separate event for every internal step: rely on the event actually received and a current read from the owner.

| Situation | What to read | Conclusion/action |
|---|---|---|
| Scan/description completed | Generation/scope/source fingerprint, parser coverage, or description job metrics | Do not declare unsupported/failed/skippedChanged files checked. |

## Sources and currency

Source baseline: 26.10.2026; event integration clarified on 30.10.2026. `code-map-service.js`, `code-map-description-queue.js`, `ipc/code-map.js`, `multi-project/code-map-control-center-readonly.js`, `main.js`. The facts in this card were checked against the code, not current user stores. Acceptance of new Assistant features in the installed/runtime build is not claimed in this revision.

