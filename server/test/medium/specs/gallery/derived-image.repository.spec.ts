import { Kysely } from 'kysely';
import { DerivedImageRepository } from 'src/gallery/repositories/derived-image.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { IntegrityRepository } from 'src/repositories/integrity.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md), against a real database.
let defaultDatabase: Kysely<DB>;

const setup = () => {
  const { ctx } = newMediumService(BaseService, {
    database: defaultDatabase,
    real: [AssetRepository, DerivedImageRepository, IntegrityRepository],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(DerivedImageRepository) };
};

const newAsset = async ({ ctx }: ReturnType<typeof setup>) => {
  const { user } = await ctx.newUser();
  const { asset } = await ctx.newAsset({ ownerId: user.id });
  return asset;
};

const variant = (
  assetId: string,
  path: string,
  values: { preset?: string; width?: number; isEdited?: boolean } = {},
) => ({
  assetId,
  preset: 'landscape',
  width: 1600,
  height: 900,
  isEdited: false,
  path,
  ...values,
});

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(DerivedImageRepository.name, () => {
  it('keeps one path for each preset, width and edited state', async () => {
    const test = setup();
    const { id } = await newAsset(test);

    await test.sut.create(variant(id, '/a'));
    await test.sut.create(variant(id, '/b', { width: 320 }));
    await test.sut.create(variant(id, '/c', { preset: 'square' }));
    await test.sut.create(variant(id, '/d', { isEdited: true }));

    const key = { assetId: id, preset: 'landscape', width: 1600, isEdited: false };
    await expect(test.sut.get(key)).resolves.toEqual({ path: '/a' });
    await expect(test.sut.get({ ...key, width: 320 })).resolves.toEqual({ path: '/b' });
    await expect(test.sut.get({ ...key, preset: 'square' })).resolves.toEqual({ path: '/c' });
    await expect(test.sut.get({ ...key, isEdited: true })).resolves.toEqual({ path: '/d' });
    await expect(test.sut.get({ ...key, width: 640 })).resolves.toBeUndefined();
  });

  it('gives the path on record to whoever records the same variant second', async () => {
    const test = setup();
    const { id } = await newAsset(test);

    await expect(test.sut.create(variant(id, '/first'))).resolves.toBe('/first');
    await expect(test.sut.create(variant(id, '/second'))).resolves.toBe('/first');
    await expect(test.sut.getPaths(id)).resolves.toEqual(['/first']);
  });

  it("drops one asset's variants and returns their paths", async () => {
    const test = setup();
    const [asset, other] = [await newAsset(test), await newAsset(test)];
    await test.sut.create(variant(asset.id, '/a'));
    await test.sut.create(variant(asset.id, '/b', { width: 320 }));
    await test.sut.create(variant(other.id, '/other'));

    const paths = await test.sut.deleteForAsset(asset.id);

    expect(paths.toSorted()).toEqual(['/a', '/b']);
    await expect(test.sut.getPaths(asset.id)).resolves.toEqual([]);
    await expect(test.sut.getPaths(other.id)).resolves.toEqual(['/other']);
  });

  it('goes with its asset', async () => {
    const test = setup();
    const { id } = await newAsset(test);
    await test.sut.create(variant(id, '/a'));

    await test.ctx.get(AssetRepository).remove({ id });

    await expect(test.sut.getPaths(id)).resolves.toEqual([]);
  });

  it('is known to the scan for untracked files', async () => {
    const test = setup();
    const { id } = await newAsset(test);
    await test.sut.create(variant(id, '/thumbs/known.webp'));
    const paths = ['/thumbs/known.webp', '/thumbs/unknown.webp'];

    await expect(test.sut.getPathsByPaths(paths)).resolves.toEqual([{ path: '/thumbs/known.webp' }]);
    await expect(test.ctx.get(IntegrityRepository).getTrackedPaths(paths)).resolves.toEqual([
      { path: '/thumbs/known.webp' },
    ]);
  });

  describe('deleteStale', () => {
    // it looks at every asset, so these start from an empty table
    beforeEach(() => defaultDatabase.deleteFrom('asset_derived_file').execute());

    it('drops what the config no longer has, a limited number at a time', async () => {
      const test = setup();
      const { id } = await newAsset(test);
      await test.sut.create(variant(id, '/kept'));
      await test.sut.create(variant(id, '/old-width', { width: 320 }));
      await test.sut.create(variant(id, '/old-preset', { preset: 'square' }));
      await test.sut.create(variant(id, '/old-edited', { width: 320, isEdited: true }));
      const valid = [
        { preset: 'landscape', width: 1600 },
        { preset: 'portrait', width: 320 },
      ];

      const first = await test.sut.deleteStale(valid, 2);
      const second = await test.sut.deleteStale(valid, 2);

      expect(first).toHaveLength(2);
      expect([...first, ...second].toSorted()).toEqual(['/old-edited', '/old-preset', '/old-width']);
      await expect(test.sut.deleteStale(valid, 2)).resolves.toEqual([]);
      await expect(test.sut.getPaths(id)).resolves.toEqual(['/kept']);
    });

    it('drops everything when the config has no presets', async () => {
      const test = setup();
      const { id } = await newAsset(test);
      await test.sut.create(variant(id, '/a'));

      await expect(test.sut.deleteStale([])).resolves.toEqual(['/a']);
    });
  });
});
