# Generic firmware images

CI (`firmware:release` in `.gitlab-ci.yml`) fills this directory with one
firmware image per board and a `manifest.json`, using
`scripts/build-firmware-release`. They are copied into the backend image at
`/app/firmware-release`, and the backend sends them to devices instead of
compiling (`backend/src/ota/release.rs`).

Nothing here is committed but this file. A backend built without the images
keeps compiling firmware, as before.
