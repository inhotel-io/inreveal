# Derived Image Presets

**Decided:** 2026-09-22 · **Config:** `image.presets` · **Endpoint:** `GET /assets/:id/thumbnail?preset=&width=`

This is an inReveal feature. Gallery does not carry it, so every update from Gallery has to keep it working. Its files are listed under `inreveal` in `docs/fork/ownership.yml`. What it adds to other files carries an `inReveal:` comment, apart from imports and entries in lists.

## Problem

Every generated image in Gallery keeps the source photo's aspect ratio. Thumbnails and previews are scaled so that their shorter edge lands on the configured size, and the longer edge follows: a 3:2 photo stays 3:2. That is right for a photo library and wrong for anything that embeds photos in a layout: a blog hero that must be 1600×900, a card grid that wants squares, a `srcset` that needs the same crop at five widths. A site doing this has to download the preview and run its own image pipeline, which means a second copy of every photo it uses and a second place where the crop can go stale.

The existing variant slots are also fixed by an enum (`AssetFileType`) and by a unique key on `asset_file (assetId, type, isEdited)`; there is no room in that table for "one more size", let alone an admin-defined set of them.

## Decision

A **preset** is an aspect ratio plus the list of widths a client may request. The height is derived, so a preset yields exact dimensions no matter what the source looks like. Presets live in the config and default to none:

```yaml
image:
  presets:
    landscape: { aspectRatio: "16:9", widths: [1600, 1280, 960, 640, 320] }
    square: { aspectRatio: "1:1", widths: [1024, 768, 640, 320], position: attention }
```

Each preset may also set `position` (`center`, `attention` or `entropy`, the crop strategies of libvips; default `center`), `format` (default `webp`) and `quality` (default 80). Names are lowercase slugs because they appear in URLs and file names.

`image.presets` is one setting. It is saved, locked and overridden as a whole, and `IMMICH_CONFIG_IMAGE_PRESETS` takes it as JSON.

Variants are **rendered on demand and cached**, never pre-generated:

| Option                       | Why not                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Pre-generate for every asset | 9 extra files per photo for every photo, whether or not a page ever uses it; a full regeneration when a preset changes. |
| Pre-generate for a scope     | Needs album/space/tag scoping and a job trigger on scope entry/exit for a saving the lazy path gets for free.           |
| Pad instead of crop          | Hero images with bars are unusable.                                                                                     |
| Scale the long edge only     | "1600×900" would not actually be a guarantee.                                                                           |

## Request path

```
GET /assets/{id}/thumbnail?preset=landscape&width=1280[&edited=true]
```

The endpoint is the existing one. When `preset` (or `width`) is present, `size` is ignored and `AssetMediaService.viewThumbnail` hands over to `DerivedImageServer`; without them the code path is Gallery's. Reusing the endpoint means the generated SDK gains two optional query fields and nothing else, and every existing rule applies unchanged: `Permission.AssetView`, API keys, and shared links, which force `edited=true` and hide the original file name when metadata is hidden.

Validation is strict on purpose: `preset` must exist in the config **and** `width` must be one of that preset's widths, or the request is `400`. Anything else would let a client fill the cache with arbitrary sizes.

```
validate (preset, width) against the config
→ asset_derived_file lookup on (assetId, preset, width, isEdited)
→ hit:  serve the path
→ miss: pick source → render → write backend → record the row → serve
```

### Source selection (`selectDerivedImageSource`)

The cheapest source that needs no enlarging wins:

1. the **preview**, when its estimated dimensions cover the target, which is when both of its sides are at least as long. The preview's dimensions are estimated from the EXIF width and height (orientation-corrected) and `image.preview.size`, since `asset_file` does not store them;
2. the **fullsize** file, when one exists (RAW and HEIC conversions, or fullsize generation enabled);
3. the **original**, when the asset is an image in a web-friendly format (`mimeTypes.isWebSupportedImage`);
4. otherwise the preview anyway, enlarged: a soft hero beats a 404.

`edited=true` prefers the edited generated files and never falls back to the untouched original, because the edit only exists in those files. A video always renders from its preview frame.

For 16:9 at 1600 and below from typical 3:2 camera output, the 1440p preview covers every width, so no original is ever decoded. A 1600-wide 16:9 hero from a portrait photo is the case that reaches the original.

### Rendering (`Bitmap.saveCover`)

Images are processed by the Rust core, and this feature adds one operation to it: `native/crates/native_core/src/cover.rs`, exported to Node in `native_core_node/src/cover.rs`. The source is decoded by the shared pipeline (rotation, colorspace and ICC handling are its own), scaled until it covers the output, and cropped to exactly the output's size at `position`. A picture smaller than the output is enlarged with Lanczos3. Metadata is not written.

The height is `width × H / W` rounded to an even number: chroma-subsampled encoders want even dimensions, and 16:9 at every common width is an even integer anyway.

The output is written with `writeAtomically`, so a reader never sees a partial file.

### Two requests at once

Requests that arrive while a variant is being rendered wait for it (an `AsyncLock` per variant), so one server process renders it once. Two processes can still render the same variant at the same time. Every render therefore has a file name of its own, and the first row recorded stays: `DerivedImageRepository.create` returns the path on record, and the process that came second serves that one and queues its own file for deletion.

The unique file name has a second use. A deletion that was queued for an old variant can run after the variant has been rendered again, and it must not hit the new file.

### Storage

Path: `thumbs/<ownerId>/<xx>/<yy>/<assetId>_<preset>_<width>[_edited]_<uuid>.<ext>`, the same nested scheme as thumbnails, so the opt-in storage accounting (`storageUsage.includeDerivatives`) counts them. The S3 write backend is handled by `BackendMediaServer`, as for thumbnails.

## Persistence

```
asset_derived_file (id, assetId → asset CASCADE, createdAt, preset, width, height, isEdited, path)
UNIQUE (assetId, preset, width, isEdited)
```

Not in `asset_file`: its unique key is `(assetId, type, isEdited)`, `type` is an enum, and the thumbnail job owns those rows end to end (`syncFiles` deletes anything it did not just write). Derived rows are written by the serve path and are a cache index, not a record of truth: losing the table loses nothing that a request cannot recreate.

Migration `1793400000000-AddAssetDerivedFile` lives in `migrations-gallery/` like every fork migration. inReveal's databases have recorded that name, so it must never be renamed. `scripts/revert-to-immich.sql` drops the table and forgets the migration.

## Lifecycle

| Event                                              | What happens                                                                                                                                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asset deleted                                      | Rows cascade. `handleAssetDeletion` reads the paths before the delete and adds them to its `FileDelete` job.                                                                                 |
| Thumbnails made again, photo edited, video trimmed | `DerivedImageService` listens to `JobSuccess` of these jobs, drops the asset's rows and queues the files. The next request renders again.                                                    |
| Preset or width removed from the config            | The nightly `AssetDerivedFileCleanup` (in the `databaseCleanup` group) deletes rows whose `(preset, width)` is no longer configured, 1000 at a time, and queues the files. Nothing is eager. |
| Preset added                                       | Nothing. The first request renders.                                                                                                                                                          |
| Untracked-files scan (`IntegrityService`)          | The scan of the thumbnails folder knows the table, so it does not report derived images as untracked.                                                                                        |

A preset that keeps its name and widths but changes its aspect ratio, position, format or quality does not affect the variants already rendered. Give it a new name.

A variant that is being rendered in the moment its asset's thumbnails are made again may be cut from the old preview and stay until the next time.

## What this does not do

- **Face-aware cropping.** `position` is an enum with room for it; faces are already detected and stored, so a `faces` strategy could crop to keep them in frame and fall back to `attention`.
- **Pre-generation.** Deliberately. A deployment that wants warm caches can request the variants after upload from its own side.
- **Moving between storage backends.** The storage migration does not move derived images. Their rows keep the old path, and they keep being served from there.
- **Mobile.** The apps do not use presets.

## Testing

- `native/crates/native_core/tests/cover.rs`: exact output sizes for many shapes, which part each position keeps, enlarging, transparency and the color profile.
- `gallery/utils/image-preset.spec.ts`: ratio parsing, height derivation (including the even rounding and the whole 16:9 and 1:1 package), preset and width validation, preview dimension estimation, and every branch of source selection.
- `asset-media.service.gallery.spec.ts`: the serve path. 400s, a cache hit skips rendering, a miss renders with the right dimensions, position and format and records the row, `edited` handling, 404 without a source, shared-link file naming, the S3 write backend, simultaneous requests, and a second process that was first.
- `gallery/services/derived-image.service.spec.ts`: which jobs drop an asset's variants, and the nightly cleanup in batches.
- `asset.service.gallery.spec.ts`: derived paths are read before the cascade and land in `FileDelete`.
- `system-config.service.gallery.spec.ts`: the empty default, the defaults filled in, the environment variable, removing a preset, and rejections with a message an admin can act on.
- `test/medium/specs/gallery/derived-image.repository.spec.ts`: the queries against a real database.
- `ImageSettings.gallery.spec.ts`: the admin page. Empty state, adding, name and width checks, removal, reset, and locked settings.
- `derived-image.e2e-spec.ts`: a real stack. Exact dimensions and format, cache stability, square crop, no GPS data, 400 for a wrong width or preset, 401 without a login.
