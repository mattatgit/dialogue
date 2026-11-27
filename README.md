# Dialogue

Dialogue is Idealogue's private catalogue, review and publishing tool for AI-assisted interface prototypes.

The repository currently contains two layers of work:

1. the Figma-derived static interaction prototype, which remains the visual/interaction baseline; and
2. a lightweight local functional build that is proving the real project → branch → agent → prototype workflow before production infrastructure is chosen.

## Current functional state

The functional build is git-backed. A project points at a git repository (Landline: `https://github.com/mattatgit/landline`, prototype at `prototypes/app`). Dialogue fetches the repository's branches and tags, and opening one creates a **workspace**: a git worktree for that ref under `.dialogue-data/`.

Dialogue can preview any web project, from a folder of HTML files to an app with its own dev server. After a project is added, the agent works out how to run it and writes a recipe, `.dialogue/preview.json`; Dialogue proves the recipe by starting the preview and taking a screenshot (retrying with the agent up to three times), then commits it on the local default branch so it goes out with the next Save version. The project card shows the setup's progress, and a failed setup offers Retry, Fix with agent and the log. Setup waits until an AI model is signed in (Settings).

A branch workspace opens the live prototype in a sandboxed iframe on its own origin (`http://<token>.preview.localhost:<port>/`) and a continuing conversation in Comment mode. General prompts and Selection/Area/Arrow feedback share saved agent context. Each successful changed turn links to its immutable build snapshot; viewing it changes only the preview. After review, **Save a version** commits the current Draft and atomically pushes the branch and numbered **Vn** tag using a per-project deploy key. Unsuccessful pushes leave the Draft retryable. Historical builds remain read-only, with a close action returning to current.

The Create a prototype modal accepts a Figma design/file link in **Add a design file** and converts it to a removable chip. Pasting a Figma link anywhere in a review comment extracts the link into the same removable attachment without discarding the surrounding feedback. When the request is sent, Dialogue reads that file or selected node through the read-only Figma API and gives the agent the design data; a missing token or inaccessible file prevents the request from starting instead of silently passing a URL. During that request, the agent can download SVG or PNG assets explicitly marked for export in the attached design, at their configured scale, and add only the assets needed to the prototype. No assets are imported automatically when a link is pasted.

The three earlier functional milestones (Landline V22, V23, V24 on Matt's Mac) are superseded by this model; `docs/CURRENT.md` records them.

The next milestone is the first **real designer-driven change** made through the conversation on a Landline branch, then pushed and opened as a pull request.

Accounts now provide invitation-only passkey/email-code sign-in and one shared workspace. Local development has explicit quick sign-in identities and persistent sessions. See [Accounts setup](docs/ACCOUNTS.md); named app/site/prototype cards and live editing badges remain planned.

The current workspace replaces Activity and the visible LLM console with one continuing branch conversation. General prompts and visual comments share saved OMP context, complete replies and retained attachments. Explicit **View build** links preview snapshots without rewinding the conversation. **Save a version** lives beside Share, while Reload sits beside Grid. See [conversation design](docs/DESIGN.md#conversation-sidebar-2026-11-04) and [continuity architecture](docs/ARCHITECTURE.md#continuing-branch-conversations-2026-11-04); earlier terminal descriptions are historical.

Production requires Linux worker namespaces and systemd resource scopes, with a shared admission budget and no direct-process fallback. Local development keeps direct execution. [Worker isolation and host requirements](docs/WORKERS.md) records the Setup & install handoff and mandatory target acceptance check; this branch does not deploy the app.

## Run the lightweight local build

Requirements:

- Node.js 22.13 or newer
- `git`, `ttyd`, `tmux` and `omp` (oh-my-pi) on PATH — the Nix devshell provides all four (omp from the `llm-agents` flake input); outside it, install omp yourself
- whatever the previewed projects need, typically `node`/`npm`; Chromium (optional) for card and tile screenshots — the devshell provides both

Run `npm ci` and copy `.env.example` to `.env` first. Set the local owner/member addresses there; development mail is written locally, never sent.

Start Dialogue in one of these ways:

```text
dev                          # inside the Nix devshell: live-reloading dev server at http://localhost:8080
npm start                    # plain server at your DIALOGUE_ORIGIN (default local example: http://localhost:4173)
Start Dialogue.command       # double-click on macOS to open the trusted local profile in your browser
nix run .#vm                 # headless NixOS demo VM with nginx; console prints http://127.0.0.1:8483 and the ssh command
cp .env.example .env         # set OPENROUTER_API_KEY for the agent and FIGMA_ACCESS_TOKEN for read-only Figma attachments
```

The Mac launcher reads `~/Library/Application Support/Dialogue Local Acceptance/review.env`. A different existing profile can be selected with `DIALOGUE_PROFILE_FILE`. It needs Nix, an existing data directory and model home, and the trusted repository list. The first launch prepares the pinned tools and application dependencies. Double-clicking again reopens the same server. Press **Return** in the launcher window to quit. For an older server started from Terminal, quit it there once before using the launcher. Local ChatGPT sign-in opens in the browser; set `DIALOGUE_CHATGPT_LOGIN_METHOD=device` in a headless Mac profile to prefer a device code.

Local application data — the bare git mirrors, worktrees, preview setup trees and logs, screenshots and (in the VM) the omp home directory — is stored in `.dialogue-data/`. That folder is deliberately excluded from Git.

See `docs/LOCAL_BUILD.md` for the workflow, data layout and limitations, and `docs/DEVELOPMENT.md` for the devshell, environment overrides and VM.

## Static design prototype

The HTML/CSS remains the design baseline, but the account sign-in and functional pages require the server. Direct file opening does not provide accounts or the live project workflow.

Current static prototype UI/interaction coverage includes:

- passkey/email-code sign-in when served by Dialogue
- Projects and project detail views
- New Project and Profile modals
- image upload previews
- modal motion/backdrop closing
- prototype owner view
- Share modal with copy interaction
- Restart interaction and `R` shortcut
- Settings skeleton
- HTML/CSS-only public Share shell

Inter Tight is the primary UI typeface. Figma-exported SVG/PNG assets are stored in `assets/`. The terminal text uses Space Mono (OFL), while its chrome uses Inter Tight; JetBrains Mono remains for agent-output excerpts.

## Project documentation

- `CONTEXT.md` — `Load project context` loading instructions
- `docs/CURRENT.md` — concise active state and next step
- `docs/PRODUCT.md` — product purpose and planned capabilities
- `docs/ARCHITECTURE.md` — current development and production architecture direction
- `docs/DESIGN.md` — Figma source and UI conventions
- `docs/DEVELOPMENT.md` — branches, devshell, VM and development workflow
- `docs/LOCAL_BUILD.md` — lightweight local functional build
- `docs/API.md` — local HTTP/SSE/WebSocket contract
- `docs/ACCOUNTS.md` — accounts, shared membership, development sign-in and deployment configuration
- `docs/WORKERS.md` — worker isolation, resource policy, host contract and Linux acceptance checks
- `docs/superpowers/specs/2026-09-23-git-workspaces-web-terminal-design.md` — approved design for the git-workspace/terminal build

## Branches

- `main` — stable/tested baseline; eventually production
- `develop` — current integration branch and standard context-loading source
- `feature/*` — focused implementation work

New work normally branches from `develop`, is tested, and returns through a pull request.

## Important

GitHub is the source of truth for the Dialogue application source and durable project documentation. The git mirrors and worktrees Dialogue creates under `.dialogue-data/` are runtime artifacts and should not be committed to this repository.

Do not commit credentials, API keys, database secrets, environment files, `.dialogue-data/`, generated `node_modules/` or runtime logs.
