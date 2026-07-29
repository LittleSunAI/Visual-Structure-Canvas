# Visual Structure Canvas

[English](README.md) | [Русский](README-RU.md)

**Version 0.5 · Active development · Windows desktop application**

> The application interface is currently available in Russian only.

Visual Structure Canvas is a desktop workspace for exploring and explaining complex software projects. It turns folders, source code, ideas, AI-assisted work, and execution history into navigable visual maps instead of leaving them scattered across unrelated tools.

The application combines a visual idea canvas, project and code maps, project-wide search, Codex chat, smart-memory workflows, and an auditable task center in one environment.

## What it can do

- Build idea maps from capsules, links, drawing areas, media, and reusable templates.
- Visualize project folders and files, open several folder areas on the same canvas, and move items with drag and drop.
- Explore source code through project structure, file contents, call relationships, dependencies, impact paths, and cycle-oriented views.
- Search decoded names and descriptions and show matching folders or files on the main canvas.
- Open supported files inside the application and inspect their source or launch them in an external program.
- Work with Codex through an integrated chat with project context, attachments, model selection, reasoning settings, and access controls.
- Use Smart Memory to turn a broad request into a staged plan with specialized model routes, checks, execution records, and recovery data.
- Inspect tasks in the Task Center: the task itself, plan, AI stages, checks, models, memory, history, and final result.
- Customize the interface with multiple themes, scale settings, text and card sizing, motion preferences, and an interactive guided tour.
- Protect ongoing work with autosave, an action journal, emergency drafts, recovery prompts, and a preflight review for AI-assisted file descriptions.

## Requirements

For the full source version, install:

- **Windows 10 or Windows 11, x64**.
- **Node.js 24** with npm. Version 24 is the version used for release verification.
- **.NET 8 SDK** for building the Roslyn-based C# project analyzer.
- **Python 3.11 or newer** for Python analysis and system-template preparation.
- **Codex CLI 0.145.0-alpha.0 or newer**, or a compatible ChatGPT/Codex extension for Visual Studio Code that contains `codex.exe`.
- A signed-in Codex account and internet access for features that send requests to an AI model.

The main application can open without Codex, but AI chat, descriptions, Smart Memory, and AI-driven tasks remain unavailable until Codex is connected. Language analyzers also require their respective runtimes.

No API keys, tokens, personal authorization data, project indexes, or user projects are included in this repository.

## Quick start

1. Clone or download the repository.
2. Install the requirements listed above.
3. Run **`Запустить приложение.cmd`**.

On the first launch, the script installs the exact npm dependencies from `package-lock.json`, builds the C# analyzer when .NET is available, and starts the Electron application.

Manual launch:

```powershell
npm ci
dotnet build tools/code-map-roslyn/CodeMapRoslyn.csproj -c Release --nologo
npm start
```

If PowerShell blocks `npm.ps1`, run the npm commands as `npm.cmd`, for example:

```powershell
npm.cmd ci
npm.cmd start
```

## Codex connection

Install and sign in to Codex before using AI features. Visual Structure Canvas looks for a compatible `codex.exe` in the system `PATH` and in supported Visual Studio Code extension locations. Authentication remains in the user's Codex environment and is never stored in the repository.

After launching the application, use the Codex status and access controls in the lower chat panel. Smart Memory can be enabled separately and can route different work stages through different model and reasoning presets.

## Tests

Install dependencies and run the main automated suite:

```powershell
npm ci
npm test
```

`npm test` first builds the C# analyzer and then runs the core unit and integration suite for project services, code maps, Codex communication, Smart Memory, Task Center projections, safety, recovery, and interface state. Additional Electron, integration, real-request, stress, and performance scenarios are listed in `package.json`.

Real-request tests may consume model usage and should only be started intentionally in an authenticated test environment.

## Build a Windows release

Run **`Собрать стабильную версию.cmd`** or:

```powershell
npm ci
npm run release:stable
```

The generated release is placed in `releases/<release-id>/win-unpacked/`. The `releases/stable-release.json` file points to the current stable build. Generated releases are intentionally excluded from Git; publish the resulting executable or archive through GitHub Releases.

## Local and generated data

The repository excludes dependencies, builds, test evidence, project indexes, logs, caches, local settings, secrets, and user-specific workspaces. These files are generated locally or belong to a particular computer or project. Source templates required by Smart Memory are included in `system-template` and `system-template-codex`.

## Project status

Version **0.5.0** is a pre-release development version. The application is functional and tested on Windows, but interfaces, storage formats, and workflows may still change before version 1.0. The current interface language is Russian.

## License

This project is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Noncommercial use is permitted under its terms. Commercial use requires separate permission from the copyright holder.
