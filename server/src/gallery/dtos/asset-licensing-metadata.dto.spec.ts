import { AssetMediaCreateDto } from 'src/dtos/asset-media.dto.js';
import { AssetMetadataBulkUpsertDto, AssetMetadataUpsertDto } from 'src/dtos/asset.dto.js';
import {
  ASSET_LICENSING_METADATA_KEY,
  AssetLicensingMetadataSchema,
} from 'src/gallery/dtos/asset-licensing-metadata.dto.js';

const assetId = '0f9b1e2c-4a5d-4c8e-9f10-2b3c4d5e6f70';
const value = {
  creditText: { cs: 'Fotografie: Nick shul', en: 'Photo: Nick shul' },
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:Divok%C3%A1_%C5%A0%C3%A1rka.jpg',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  modificationNote: { cs: 'Oříznuto na 16:9', en: 'Cropped to 16:9' },
  rightsNote: null,
};
const item = { key: ASSET_LICENSING_METADATA_KEY, value };

describe('asset licensing metadata', () => {
  it('accepts the five fields and preserves the localized values', () => {
    expect(AssetLicensingMetadataSchema.parse(value)).toEqual(value);
  });

  it('allows a minimal permission note and empty or null optional fields', () => {
    expect(AssetLicensingMetadataSchema.safeParse({ rightsNote: { cs: 'Souhlas vlastníka' } }).success).toBe(true);
    expect(AssetLicensingMetadataSchema.safeParse({}).success).toBe(true);
    expect(AssetLicensingMetadataSchema.safeParse({ creditText: null }).success).toBe(true);
  });

  it.each([
    { creditText: 'Photo: Nick shul' },
    { modificationNote: { cs: '' } },
    { rightsNote: { cs: 5 } },
    { creditText: { cs_CZ: 'Photo' } },
    { creditText: {} },
    { licenseUrl: 'CC-BY-SA-4.0' },
    { sourceUrl: 'javascript:alert(1)' },
    { licenseRightsNote: { en: 'Permission' } },
  ])('rejects malformed licensing metadata: %j', (invalid) => {
    expect(AssetLicensingMetadataSchema.safeParse(invalid).success).toBe(false);
  });

  it('validates the existing single and bulk metadata writes', () => {
    expect(AssetMetadataUpsertDto.schema.safeParse({ items: [item] }).success).toBe(true);
    expect(AssetMetadataBulkUpsertDto.schema.safeParse({ items: [{ assetId, ...item }] }).success).toBe(true);

    const invalid = { ...item, value: { creditText: 'Unstructured credit' } };
    expect(AssetMetadataUpsertDto.schema.safeParse({ items: [invalid] }).success).toBe(false);
    expect(AssetMetadataBulkUpsertDto.schema.safeParse({ items: [{ assetId, ...invalid }] }).success).toBe(false);
  });

  it('also validates metadata on asset upload', () => {
    const upload = {
      fileCreatedAt: '2026-12-29T12:00:00Z',
      fileModifiedAt: '2026-12-29T12:00:00Z',
      assetData: 'file',
    };
    expect(AssetMediaCreateDto.schema.safeParse({ ...upload, metadata: JSON.stringify([item]) }).success).toBe(true);
    const invalid = { ...item, value: { licenseUrl: 'not-a-url' } };
    expect(AssetMediaCreateDto.schema.safeParse({ ...upload, metadata: JSON.stringify([invalid]) }).success).toBe(
      false,
    );
  });

  it('keeps arbitrary existing metadata keys compatible', () => {
    const arbitraryItem = { key: 'mobile-app', value: { iCloudId: 'id1' } };
    expect(AssetMetadataUpsertDto.schema.safeParse({ items: [arbitraryItem] }).success).toBe(true);
    expect(AssetMetadataBulkUpsertDto.schema.safeParse({ items: [{ assetId, ...arbitraryItem }] }).success).toBe(true);
  });
});
