import { AssetFileType, JobName } from 'src/enum.js';
import { AssetService } from 'src/services/asset.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { getForAssetDeletion } from 'test/mappers.js';
import { newTestService } from 'test/utils.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md)
describe('AssetService.handleAssetDeletion with cached derived images', () => {
  it('deletes their files with the others, having read the paths before the rows cascade away', async () => {
    const { sut, mocks } = newTestService(AssetService);
    const asset = AssetFactory.from().file({ type: AssetFileType.Thumbnail }).build();
    const variant = '/data/thumbs/aa/bb/x_landscape_1600.webp';
    mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));
    mocks.sharedSpace.getSpacePersonsForAsset.mockResolvedValue([]);
    mocks.derivedImage.getPaths.mockResolvedValue([variant]);

    await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: false });

    expect(mocks.derivedImage.getPaths).toHaveBeenCalledWith(asset.id);
    expect(mocks.derivedImage.getPaths.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.asset.remove.mock.invocationCallOrder[0],
    );
    expect(mocks.job.queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: expect.arrayContaining([asset.files[0].path, variant]) },
    });
  });
});
