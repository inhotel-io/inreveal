# Asset licensing metadata

inReveal stores licensing metadata for images and videos in the existing PostgreSQL `asset_metadata` table, under the key `licensing`. There is at most one record per asset because the primary key is (`assetId`, `key`). Its JSONB value is validated by `AssetLicensingMetadataSchema`. The existing table and indexes require no migration.

## Contract

All five properties are optional and nullable. The `licensing` key supplies the namespace.

| Property | Type | Meaning |
| --- | --- | --- |
| `creditText` | Localized text | Public attribution, including the creator, work title and copyright notice as required by the source. |
| `sourceUrl` | HTTP(S) URL | Original work or source page. |
| `licenseUrl` | HTTP(S) URL | Applicable license terms, including their version where applicable. |
| `modificationNote` | Localized text | Public description of changes such as cropping, resizing or format conversion. |
| `rightsNote` | Localized text | Internal editorial note about permission, restrictions or evidence. |

Localized text is an object keyed by canonical BCP 47 language tags, with at least one nonblank string value. A single language is sufficient. Preserve required attribution and original permission wording in the supplied language. Keep reviewed translations alongside it. Readers should select the requested locale, then its base language, then a configured gallery default, then a deterministic available language.

The field names are exact. Unknown properties, malformed URLs, plain-string localized values, and invalid locale keys are rejected when writing `licensing` metadata. The absence of metadata or of a license URL does not establish permission. A rights note can record direct authorization when public licensing terms are unavailable. It remains an editorial record, not an automated permission assessment.

## API

The existing authenticated asset metadata APIs support the new key. Their request envelopes and routes stay the same.

- `PUT /api/assets/:id/metadata` writes a licensing record for one asset.
- `PUT /api/assets/metadata` can write records for multiple assets.
- `GET /api/assets/:id/metadata/licensing` reads the licensing record.
- `GET /api/assets/:id/metadata` includes the record in the metadata list.
- The `metadata` multipart JSON field on `POST /api/assets` also accepts the record. A duplicate upload returns the existing asset ID without updating its existing licensing record. Use the metadata upsert to update it explicitly after checking the source.

The generic API schema continues to accept arbitrary metadata keys. The new field-level validation applies to the reserved `licensing` key only. Upsert replaces the complete JSONB value for each key. To change one translation, read the existing value and retain the other fields and translations when writing it back. Existing asset read and update permissions apply.

Example single-asset upsert body:

```json
{
  "items": [
    {
      "key": "licensing",
      "value": {
        "creditText": {
          "cs": "Divoká Šárka · Nick shul / Wikimedia Commons",
          "en": "Divoká Šárka · Nick shul / Wikimedia Commons"
        },
        "sourceUrl": "https://commons.wikimedia.org/wiki/File:Divok%C3%A1_%C5%A0%C3%A1rka.jpg",
        "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
        "modificationNote": {
          "cs": "Oříznuto na 16:9",
          "en": "Cropped to 16:9"
        },
        "rightsNote": null
      }
    }
  ]
}
```

## Gallery and publishing integration

The canonical inHotel gallery tables identify assets through their existing inReveal UUID. Rights metadata remains in inReveal. Generated previews, thumbnails, responsive renditions and transcodes share the underlying asset's metadata. A separately uploaded crop needs its own record.

The inHotel backend gallery API should expose the four public fields, retaining the existing descriptive caption and alt text. The rights note belongs in the authenticated gallery editorial API. Existing inReveal asset metadata reads use asset-reader permissions, so do not put confidential contracts, invoices or personal release documents into the note. The public GoVisit projection must omit it.

GoVisit can resolve localized credits and modification notes and link the source and license URLs for inline images, covers and gallery views. Those consumer changes, including any public structured web metadata, are separate from this inReveal storage contract.

Existing descriptions are retained until the rights records are populated and consumers display their attribution. Backfill data from original source evidence without guessing terms or permissions.

## Verification

- [Typed contract and validation](../server/src/gallery/dtos/asset-licensing-metadata.dto.ts)
- [Existing API DTO hooks](../server/src/dtos/asset.dto.ts)
- [Focused tests](../server/src/gallery/dtos/asset-licensing-metadata.dto.spec.ts)

Test both the single and bulk metadata writes and uploader, including localized text, invalid input and unchanged behavior of other metadata keys.

Background standards: [IPTC Photo Metadata Standard](https://iptc.org/std/photometadata/specification/IPTC-PhotoMetadata-2025.1.html), [IPTC Video Metadata Hub](https://iptc.org/standards/video-metadata-hub/recommendation/), and [Creative Commons BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
