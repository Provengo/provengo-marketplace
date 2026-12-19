# vibe-web

Test a website by talking to Claude Code. Point `/pvg-vibe-web` at a site and the plugin scans it, then builds and runs comprehensive test suites for you. Drive it from the project web page, or from the Claude Code console, which adds a compact pane showing what is running and what needs you, with approvals you can answer inline.

## Prerequisites

- Node 22.13 or newer.
- The `@provengo/vibe-testing` engine. The launcher installs or updates it automatically if it is missing.
- The engine also needs Java, Chrome, a recent Provengo build, and an agent login (Claude Code or an API key). See the engine package's own prerequisites for the details.

## Install

    /plugin marketplace add Provengo/provengo-marketplace
    /plugin install vibe-web@provengo

## Use

    /pvg-vibe-web https://your-site.example

This opens the project page and the console pane. Answer approvals and alerts right in the pane. Whatever you type on the page or in the console shows up in both, so you can switch between them at any time.

## License

Governed by the [Provengo Terms of Use](https://downloads.provengo.tech/Terms-of-Use.pdf).
