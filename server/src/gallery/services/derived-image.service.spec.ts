import { JobName, JobStatus } from 'src/enum.js';
import { DerivedImageService } from 'src/gallery/services/derived-image.service.js';
import { clearConfigCache } from 'src/utils/config.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

// inReveal: derived image presets (specs/2026-09-22-derived-image-presets-design.md)
describe(DerivedImageService.name, () => {
  let sut: DerivedImageService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    clearConfigCache();
    ({ sut, mocks } = newTestService(DerivedImageService));
    mocks.derivedImage.deleteForAsset.mockResolvedValue([]);
    mocks.derivedImage.deleteStale.mockResolvedValue([]);
  });

  describe('onJobSuccess', () => {
    it.each([
      JobName.AssetGenerateThumbnails,
      JobName.AssetEditThumbnailGeneration,
      JobName.AssetVideoTrimGenerate,
    ] as const)('drops the cached variants of an asset once %s has replaced its files', async (name) => {
      const files = ['/data/thumbs/aa/bb/x_landscape_1600_1.webp', '/data/thumbs/aa/bb/x_square_320_2.jpeg'];
      mocks.derivedImage.deleteForAsset.mockResolvedValue(files);

      await sut.onJobSuccess({ job: { name, data: { id: 'asset-1' } }, response: JobStatus.Success });

      expect(mocks.derivedImage.deleteForAsset).toHaveBeenCalledExactlyOnceWith('asset-1');
      expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({ name: JobName.FileDelete, data: { files } });
    });

    it('queues no file deletion when nothing was cached', async () => {
      await sut.onJobSuccess({
        job: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        response: JobStatus.Success,
      });

      expect(mocks.derivedImage.deleteForAsset).toHaveBeenCalledWith('asset-1');
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it.each([JobStatus.Skipped, JobStatus.Failed])('keeps the variants when the job ended as %s', async (response) => {
      await sut.onJobSuccess({ job: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } }, response });

      expect(mocks.derivedImage.deleteForAsset).not.toHaveBeenCalled();
    });

    it('ignores every other job', async () => {
      await sut.onJobSuccess({
        job: { name: JobName.SmartSearch, data: { id: 'asset-1' } },
        response: JobStatus.Success,
      });

      expect(mocks.derivedImage.deleteForAsset).not.toHaveBeenCalled();
    });
  });

  describe('handleDerivedFileCleanup', () => {
    it('removes every variant whose preset or width has left the config, batch by batch', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        image: { presets: { square: { aspectRatio: '1:1', widths: [1024, 320] } } },
      } as any);
      mocks.derivedImage.deleteStale
        .mockResolvedValueOnce(['/data/thumbs/a_landscape_1600.webp', '/data/thumbs/b_landscape_1600.webp'])
        .mockResolvedValueOnce(['/data/thumbs/c_square_768.webp'])
        .mockResolvedValueOnce([]);

      await expect(sut.handleDerivedFileCleanup()).resolves.toBe(JobStatus.Success);

      expect(mocks.derivedImage.deleteStale).toHaveBeenCalledTimes(3);
      expect(mocks.derivedImage.deleteStale).toHaveBeenCalledWith([
        { preset: 'square', width: 1024 },
        { preset: 'square', width: 320 },
      ]);
      expect(mocks.job.queue).toHaveBeenCalledTimes(2);
      expect(mocks.job.queue).toHaveBeenNthCalledWith(1, {
        name: JobName.FileDelete,
        data: { files: ['/data/thumbs/a_landscape_1600.webp', '/data/thumbs/b_landscape_1600.webp'] },
      });
      expect(mocks.job.queue).toHaveBeenNthCalledWith(2, {
        name: JobName.FileDelete,
        data: { files: ['/data/thumbs/c_square_768.webp'] },
      });
    });

    it('takes an empty preset list as "everything is stale"', async () => {
      mocks.systemMetadata.get.mockResolvedValue({});

      await sut.handleDerivedFileCleanup();

      expect(mocks.derivedImage.deleteStale).toHaveBeenCalledExactlyOnceWith([]);
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });
  });
});
