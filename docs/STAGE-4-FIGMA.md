# Figma reading in local Dialogue

Internal Mac candidate 2.0.6, build 20007. Tested on the office Apple Silicon Mac on 10 December 2026. The Stage 4A base is a58286f3503e6c4585a345d2a22d6b71681109bf.

## Setup and use

Open **Settings → Figma → Manage token**. Paste your personal Figma token with **File content (read)** permission, then choose **Save token**. Use a Figma account with access to the design. Each designer sets this up once on their Mac. The same panel can replace an expired token or disconnect it.

In Figma, copy a link to a frame, section or component. Paste it alongside an instruction in the Dialogue composer. The link becomes a removable chip and the rest of the message stays editable. The posted message uses the actual node name. Existing messages without a stored name retain their previous fallback label. File-level links continue to give the agent a shallow outline to inspect on demand. [Figma file endpoints](https://developers.figma.com/docs/rest-api/file-endpoints/)

## What failed in 2.0.5

The reader was present, but expected a development environment token. The installed Mac application starts with its own environment and offered no credential setup. A second defect affected follow-up reads and exports. The reader encoded the workspace ID in its request URL, while the local V2 route filter expected a literal separator. The filter and handler now use the same route definition and retain the running-request access checks.

AppKit stores the token in the local login Keychain. The workspace pilot also keys it to the signed-in workspace account. The backend receives it over the private native control pipe. The web interface receives connection status only. The existing Figma reader now provides both the selected node's layer tree and a rendered PNG to OMP. The request stores these as private local inputs outside prototype source. A portable message exposes the canonical Figma URL and node label.

## Acceptance

| Check | Result |
| --- | --- |
| Live Figma and OMP | Pasted the Dialogue “Create a project modal” frame into the real editor. The packaged runtime retrieved the layer tree and a 35,406-byte PNG. The corresponding PNG digest was present as an image in the OMP session and its read tool opened the JSON. One authorised GPT-6 Sol request changed the seed into an interactive form. [Source frame](https://www.figma.com/design/YXlBjYhWIS1sfu8cffH5un/Dialogue?node-id=396-6264) |
| Final package and recovery | Reopened the disposable project using the final package without a Figma or provider credential. The conversation chip retained the node name and URL. The verified revision opened with Name, Prompt, Cancel and Create project. Entering both fields and submitting showed the entered name and prompt. Cancel showed cancellation. The modal measured 408 × 354 CSS pixels against the 408 × 352 Figma frame. |
| Native connection and fixtures | A QA build using the final AppKit and WebKit sources opened a genuine secure token sheet from Settings. Cancel preserved the empty connection. Temporary Keychain coverage exercised credential save, update, reopen and removal. The live token entered the packaged backend through its private control pipe for this run. Saori's personal setup was not exercised. |
| Errors and scope | Fixtures covered frames, sections and components, missing or expired credentials, inaccessible or missing nodes, malformed links, identity separation, and the request-scoped reader/exporter. Rejected reads stop before starting an agent. |
| Regression and packaging | All 225 application tests passed, with no failures or skips. Both Mac host configurations typechecked. The final internal app signature and DMG checksum verified. The live inference was run on the preflight package; the final package tightened invalid-link and missing-node checks and replayed the resulting project without sending a second model request. |

**Outstanding Stage 4B acceptance.** On a second physical Mac, verify that the same reference survives a real workspace synchronisation, reopening and an offline interval, without importing the first designer's credentials. The transfer should include the canonical URL and node label. Exclude raw Figma snapshots, private render inputs, machine paths and temporary access URLs from the synchronised message. This test uses the existing Stage 4B gate. No hosted service change is required for the local reader.

For the full Mac regression run, put the directory containing the packaged `chrome-headless-shell` on `PATH` and run `DIALOGUE_TEST_MAC_LAUNCHD=1 npm test` from the checkout with a disposable home. An intermediate rerun supplied Chromium only through `DIALOGUE_CHROMIUM`, which two fixture servers do not inherit.
