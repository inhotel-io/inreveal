import { BadRequestException } from '@nestjs/common';
import { AssetFileType, AssetType } from 'src/enum.js';
import {
  IMAGE_PRESET_ASPECT_RATIO_PATTERN,
  type ImagePreset,
  type ImagePresets,
} from 'src/gallery/dtos/image-preset.dto.js';
import { getDimensions } from 'src/utils/asset.util.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md). A preset pins an aspect ratio and
// a list of widths; the height is derived here, so the render, the row and the file name agree on it.

type Size = { width: number; height: number };

export type ResolvedImagePreset = Size & { name: string; preset: ImagePreset };

export const parseAspectRatio = (value: string): Size => {
  if (!IMAGE_PRESET_ASPECT_RATIO_PATTERN.test(value)) {
    throw new Error(`Invalid aspect ratio "${value}": expected "W:H"`);
  }
  const [width, height] = value.split(':').map(Number);
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid aspect ratio "${value}": both sides must be positive`);
  }
  return { width, height };
};

/**
The output height for a preset width, rounded to the nearest even number: chroma-subsampled encoders (JPEG 4:2:0, WebP)
want even dimensions, and 16:9 at every common width is an even integer anyway (1600 -> 900, 1280 -> 720, 320 -> 180).
*/
export const getPresetHeight = (width: number, aspectRatio: string): number => {
  const ratio = parseAspectRatio(aspectRatio);
  const exact = (width * ratio.height) / ratio.width;
  return Math.max(2, Math.round(exact / 2) * 2);
};

/**
Validates a `?preset=&width=` request against the config. Both must match exactly: a width that is not listed is
rejected rather than rendered, so the cache only ever holds what an admin chose.
*/
export const resolveImagePreset = (
  presets: ImagePresets,
  name: string | undefined,
  width: number | undefined,
): ResolvedImagePreset => {
  if (!name) {
    throw new BadRequestException('preset is required when width is specified');
  }

  const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
  if (!preset) {
    throw new BadRequestException(`Unknown image preset "${name}"`);
  }

  if (width === undefined) {
    throw new BadRequestException(`width is required for preset "${name}"`);
  }

  if (!preset.widths.includes(width)) {
    throw new BadRequestException(
      `Width ${width} is not configured for preset "${name}" (allowed: ${preset.widths.join(', ')})`,
    );
  }

  return { name, width, height: getPresetHeight(width, preset.aspectRatio), preset };
};

/** Every (preset, width) pair the config allows, which the nightly cleanup keeps. */
export const listConfiguredPresetVariants = (presets: ImagePresets): { preset: string; width: number }[] =>
  Object.entries(presets).flatMap(([preset, { widths }]) => widths.map((width) => ({ preset, width })));

/** Whether `target` can be cut from `source` without enlarging it, which is exactly when both sides fit. */
export const coversWithoutEnlargement = (source: Size, target: Size): boolean =>
  source.width >= target.width && source.height >= target.height;

/**
The size of the preview file: its short side is scaled to `previewSize`, never enlarged. Zeros when the original's size
is unknown.
*/
export const estimatePreviewDimensions = (original: Size, previewSize: number): Size => {
  if (original.width <= 0 || original.height <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(1, previewSize / Math.min(original.width, original.height));
  return { width: Math.round(original.width * scale), height: Math.round(original.height * scale) };
};

export type DerivedImageSource = { kind: 'preview' | 'fullsize' | 'original'; path: string };

export type DerivedImageSourceAsset = {
  type: AssetType;
  originalPath: string;
  exifImageWidth: number | null;
  exifImageHeight: number | null;
  orientation: string | null;
  files: { type: AssetFileType; path: string; isEdited: boolean }[];
};

/**
Picks the file to cut a variant from. The cheapest one that needs no enlarging wins:
  1. the preview, when its estimated size covers the target;
  2. the fullsize file, when there is one (RAW and HEIC conversions, or fullsize generation turned on);
  3. the original, when it is an image in a web-friendly format;
  4. otherwise the preview anyway, enlarged: a soft picture is better than none.
`edited` prefers the edited files and falls back to the others, in the order `getForThumbnail` has.
*/
export const selectDerivedImageSource = (
  asset: DerivedImageSourceAsset,
  target: Size,
  options: { previewSize: number; edited: boolean; isWebSupportedImage: (path: string) => boolean },
): DerivedImageSource | undefined => {
  const find = (type: AssetFileType) =>
    asset.files.find((file) => file.type === type && file.isEdited === options.edited) ??
    (options.edited ? asset.files.find((file) => file.type === type && !file.isEdited) : undefined);

  const preview = find(AssetFileType.Preview);
  const fullsize = find(AssetFileType.FullSize);
  const usingEditedFiles = options.edited && asset.files.some((file) => file.isEdited);

  if (
    preview &&
    coversWithoutEnlargement(estimatePreviewDimensions(getDimensions(asset), options.previewSize), target)
  ) {
    return { kind: 'preview', path: preview.path };
  }

  if (fullsize) {
    return { kind: 'fullsize', path: fullsize.path };
  }

  // An edit exists only in the generated files, so an edited asset never falls back to its untouched original.
  if (!usingEditedFiles && asset.type === AssetType.Image && options.isWebSupportedImage(asset.originalPath)) {
    return { kind: 'original', path: asset.originalPath };
  }

  return preview ? { kind: 'preview', path: preview.path } : undefined;
};
