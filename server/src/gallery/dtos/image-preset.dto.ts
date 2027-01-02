import z from 'zod';
import { ImageFormat, ImageFormatSchema } from 'src/enum.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md). A leaf module: it must not
// import from src/dtos.

export const IMAGE_PRESET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const IMAGE_PRESET_ASPECT_RATIO_PATTERN = /^\d{1,4}:\d{1,4}$/;

/** Where the crop comes from when a photo has another aspect ratio than the preset: CoverPosition of the native core. */
export enum ImagePresetPosition {
  Center = 'center',
  Attention = 'attention',
  Entropy = 'entropy',
}

const ImagePresetPositionSchema = z
  .enum(ImagePresetPosition)
  .describe('Where to crop from when the source aspect differs')
  .meta({ id: 'ImagePresetPosition' });

// A preset is an aspect ratio plus the widths a client may request; the height is derived.
const ImagePresetSchema = z
  .object({
    aspectRatio: z
      .string()
      .regex(IMAGE_PRESET_ASPECT_RATIO_PATTERN, 'Aspect ratio must be W:H, e.g. 16:9')
      .refine((value) => value.split(':').every((side) => Number(side) > 0), {
        message: 'Aspect ratio sides must be positive',
      })
      .describe('Aspect ratio as W:H, e.g. "16:9" or "1:1". The output height is derived from it.'),
    widths: z
      .array(z.int().min(16).max(8192))
      .min(1)
      .max(32)
      .refine((widths) => new Set(widths).size === widths.length, { message: 'Widths must be unique' })
      .describe('Output widths (px) a client may request for this preset'),
    position: ImagePresetPositionSchema.default(ImagePresetPosition.Center),
    format: ImageFormatSchema.default(ImageFormat.Webp),
    quality: z.int().min(1).max(100).default(80).describe('Quality'),
  })
  .meta({ id: 'AdminConfigImagePresetDto' });

export type ImagePreset = z.infer<typeof ImagePresetSchema>;

// Added to the image section of the config. Optional there, as an admin page or a config file from before presets
// has none.
export const GalleryImagePresetsSchema = z
  .record(z.string(), ImagePresetSchema)
  .default({})
  // A key schema on the record would report every bad name as the opaque "Invalid key in record"; this names the
  // offending preset instead.
  .superRefine((presets, ctx) => {
    for (const name of Object.keys(presets)) {
      if (!IMAGE_PRESET_NAME_PATTERN.test(name)) {
        ctx.addIssue({
          code: 'custom',
          message: `Preset name "${name}" must be a lowercase slug (a-z, 0-9, -), max 32 characters`,
        });
      }
    }
  })
  .describe('Derived image presets, keyed by name. Empty unless an admin adds one.');

export type ImagePresets = z.infer<typeof GalleryImagePresetsSchema>;

export const galleryImagePresetsDefaults: ImagePresets = {};

// Spread into AssetMediaOptionsDto. With `preset`, `size` is ignored and the response has exactly the preset's size.
export const ImagePresetQuery = {
  preset: z
    .string()
    .regex(IMAGE_PRESET_NAME_PATTERN)
    .optional()
    .describe('Derived image preset name (see system config image.presets). Requires width.'),
  width: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe('Output width in pixels; must be one of the widths configured for the preset'),
};
