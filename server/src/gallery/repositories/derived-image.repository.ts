import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, Selectable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { DB } from 'src/schema/index.js';
import { AssetDerivedFileTable } from 'src/schema/tables/asset-derived-file.table.js';
import { asUuid, withFiles } from 'src/utils/database.js';

type DerivedImageKey = Pick<Selectable<AssetDerivedFileTable>, 'assetId' | 'preset' | 'width' | 'isEdited'>;

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md). The rows index a cache that is
// filled when a variant is first requested.
@Injectable()
export class DerivedImageRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /** What a variant is cut from, and what its file and download names are made of. */
  @GenerateSql({ params: [DummyValue.UUID] })
  getAsset(id: string) {
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .select([
        'asset.id',
        'asset.ownerId',
        'asset.type',
        'asset.originalPath',
        'asset.originalFileName',
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
      ])
      .select(withFiles)
      .where('asset.id', '=', asUuid(id))
      .executeTakeFirst();
  }

  @GenerateSql({ params: [{ assetId: DummyValue.UUID, preset: DummyValue.STRING, width: 1600, isEdited: false }] })
  get({ assetId, preset, width, isEdited }: DerivedImageKey) {
    return this.db
      .selectFrom('asset_derived_file')
      .select('path')
      .where('assetId', '=', asUuid(assetId))
      .where('preset', '=', preset)
      .where('width', '=', width)
      .where('isEdited', '=', isEdited)
      .executeTakeFirst();
  }

  /**
  Records a rendered variant and returns the path on record. Two server processes can render the same variant at once:
  the first row stays, and the other caller gets its path back.
  */
  async create(file: Insertable<AssetDerivedFileTable>): Promise<string> {
    const { path } = await this.db
      .insertInto('asset_derived_file')
      .values(file)
      .onConflict((oc) =>
        // an update that changes nothing, as `do nothing` would return no row
        oc
          .columns(['assetId', 'preset', 'width', 'isEdited'])
          .doUpdateSet((eb) => ({ path: eb.ref('asset_derived_file.path') })),
      )
      .returning('path')
      .executeTakeFirstOrThrow();
    return path;
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getPaths(assetId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('asset_derived_file')
      .select('path')
      .where('assetId', '=', asUuid(assetId))
      .execute();
    return rows.map(({ path }) => path);
  }

  /** The variants among `paths`, for IntegrityService: they sit in the thumbnails folder its untracked-file scan walks. */
  @GenerateSql({ params: [DummyValue.STRING] })
  getPathsByPaths(paths: string[]) {
    return this.db.selectFrom('asset_derived_file').select('path').where('path', 'in', paths).execute();
  }

  /** Drops an asset's rows and returns their paths, for the caller to delete. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async deleteForAsset(assetId: string): Promise<string[]> {
    const rows = await this.db
      .deleteFrom('asset_derived_file')
      .where('assetId', '=', asUuid(assetId))
      .returning('path')
      .execute();
    return rows.map(({ path }) => path);
  }

  /**
  Drops rows whose (preset, width) is not in `valid`, `limit` at a time so a large cache holds no lock for long, and
  returns their paths. An empty result means that none are left.
  */
  async deleteStale(valid: { preset: string; width: number }[], limit = 1000): Promise<string[]> {
    const rows = await this.db
      .deleteFrom('asset_derived_file')
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('asset_derived_file as stale')
          .select('stale.id')
          .$if(valid.length > 0, (qb) =>
            qb.where((eb) =>
              eb.not(
                eb.or(
                  valid.map(({ preset, width }) =>
                    eb.and([eb('stale.preset', '=', preset), eb('stale.width', '=', width)]),
                  ),
                ),
              ),
            ),
          )
          .limit(limit),
      )
      .returning('path')
      .execute();
    return rows.map(({ path }) => path);
  }
}
