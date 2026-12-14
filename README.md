# Dialogue

Dialogue is a collaborative workspace for designing and building interactive prototypes and websites with LLM assistance. Designed for designers rather than developers, Dialogue combines a live interactive canvas, visual commenting tools, a coding agent and project history in a single native macOS application.

**Dialogue is currently in preview.** V2.1.8 is the latest internal test build for Apple Silicon Macs.

## Features

- Create interactive prototypes and websites through conversation.
- Use Select, Area and Arrow tools to request changes directly on the canvas.
- Attach images and Figma designs as references.
- Connect a supported LLM provider and choose your preferred model.
- Automatically retain project changes, conversations and build history.
- Review and restore earlier versions of a prototype.

## Installation

Dialogue requires an Apple Silicon Mac running macOS 26 or later.

Open the current internal DMG installer, drag Dialogue into Applications and launch it. The application includes its own development and agent runtime.

Public installers are not yet available.

## Getting started

1. Create or join a workspace using a passkey.
2. In Settings, connect your preferred LLM provider and select a model.
3. Choose **Create** in Projects and describe what you want to build.
4. Interact with your prototype, annotate its interface or request changes through conversation.

Check for application updates in **Settings → App**.

## Architecture

Dialogue runs its coding agent, development tools and interactive previews locally on macOS. A remote workspace service supports account management and collaboration.

Projects use Git-backed history internally, without requiring designers to manage repositories or commits. Agent requests are processed by the selected model provider.

## Roadmap

- Cross-device project synchronisation and team collaboration.
- Security and reliability acceptance.
- Share interactive prototypes through browser links.
- Export prototypes and design context for implementation by external coding agents.
- Signed and notarised macOS distribution.

Dialogue V2 replaces the original hosted architecture. V1 is no longer under active development.

## Development

See the [macOS application documentation](https://github.com/mattatgit/dialogue/blob/codex/v2-main-consolidation/docs/MAC-APPLICATION.md) for technical architecture, packaging and development checks.
