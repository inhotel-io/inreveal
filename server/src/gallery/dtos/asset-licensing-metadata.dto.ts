import z from 'zod';

export const ASSET_LICENSING_METADATA_KEY = 'licensing';

const languageTag = z.string().refine(
  (tag) => {
    try {
      return Intl.getCanonicalLocales(tag)[0] === tag;
    } catch {
      return false;
    }
  },
  { message: 'Use a canonical BCP 47 language tag' },
);

const localizedText = z
  .record(
    languageTag,
    z.string().refine((value) => value.trim().length > 0, 'Text must not be blank'),
  )
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one language or use null');

const webUrl = z.url({ protocol: /^https?$/ });

export const AssetLicensingMetadataSchema = z.strictObject({
  creditText: localizedText.nullish(),
  sourceUrl: webUrl.nullish(),
  licenseUrl: webUrl.nullish(),
  modificationNote: localizedText.nullish(),
  rightsNote: localizedText.nullish(),
});

export type AssetLicensingMetadata = z.infer<typeof AssetLicensingMetadataSchema>;

export function validateAssetLicensingMetadata(
  item: { key: string; value: Record<string, unknown> },
  context: z.RefinementCtx,
) {
  if (item.key !== ASSET_LICENSING_METADATA_KEY) {
    return;
  }

  const result = AssetLicensingMetadataSchema.safeParse(item.value);
  if (!result.success) {
    for (const issue of result.error.issues) {
      context.addIssue({ code: 'custom', path: ['value', ...issue.path], message: issue.message });
    }
  }
}
