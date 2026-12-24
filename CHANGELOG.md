# Changelog

## [1.0.8] - 2026-12-24

### Changed

- Use transcript activity sync for successful file-edit tools and completed agent turns instead of sending a separate raw file heartbeat. This avoids the extra direct file-write record observed in 1.0.7; WakaTime CLI remains responsible for metrics and file attribution.
- Clarify the Oh-My-Pi project-scoped marketplace installation command and packaging/license documentation. Include the BSD-3-Clause notice for adapted WakaTime code alongside the project's MIT license.

### Fixed

- Serialize sync requests within each extension process, coalesce repeat activity per project, and retain a trailing request when new activity arrives during a running sync.
- Bound sync termination and quit waiting without starting another child before the previous child closes. Give the standalone `--sync` command a bounded chance to start its worker before exiting.
- Add a download deadline and remove incomplete archives after failed or aborted downloads. Add best-effort shared-log rotation near 1 MB.

### Verification and known limitations

- Verified end-to-end on Windows with Oh-My-Pi 19.8.11 and wakatime-cli 2.28.5, including activity delivery and an existing-file `edit` adding 10 lines, recorded as 10 AI line changes.
- A new-file `write` can record AI activity and total file lines without AI line changes. Controlled tests of both 1.0.7 and this update reproduced the same limitation in upstream Oh-My-Pi transcript parsing by wakatime-cli. This release does not fix that metric; follow [wakatime-cli #1699](https://github.com/wakatime/wakatime-cli/issues/1699).
- The equivalent Pi host integration, non-Windows end-to-end behavior, and human line attribution have not been independently verified. On quit, a trailing sync is best effort after the two-second wait; separate host processes do not share a global worker.
